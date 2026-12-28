/**
 * The host process must outlive a bad frame from the extension: it serves every
 * agent, so one oversized or malformed reply may only fail its own request.
 *
 * Run with: node --test tests/
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_INBOUND_BYTES } from '../host/protocol.js';

const HOST = fileURLToPath(new URL('../host/index.js', import.meta.url));

function frame(payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf-8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Collects the frames the host writes and hands them out one at a time. */
function frameReader(stream) {
  let buffer = Buffer.alloc(0);
  const frames = [];
  const waiters = [];
  stream.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const end = 4 + buffer.readUInt32LE(0);
      const message = JSON.parse(buffer.subarray(4, end).toString('utf-8'));
      buffer = buffer.subarray(end);
      if (waiters.length > 0) waiters.shift()(message);
      else frames.push(message);
    }
  });
  return () => (frames.length > 0
    ? Promise.resolve(frames.shift())
    : new Promise((resolve) => waiters.push(resolve)));
}

describe('host native messaging loop', { skip: process.platform === 'win32', timeout: 15000 }, () => {
  let dir;
  let host;
  let nextFrame;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'clz-host-'));
    host = spawn(process.execPath, [HOST], {
      env: { ...process.env, CLAUDEZILLA_IPC_DIR: dir },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    nextFrame = frameReader(host.stdout);
    while (!existsSync(join(dir, 'claudezilla-auth.token'))) {
      assert.equal(host.exitCode, null, 'host exited before it was ready');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });

  after(async () => {
    if (host.exitCode === null && host.signalCode === null) {
      const exited = once(host, 'exit');
      host.stdin.end();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  async function assertHostAnswersPing(id) {
    host.stdin.write(frame(JSON.stringify({ id, command: 'ping' })));
    const reply = await nextFrame();
    assert.equal(reply.id, id);
    assert.equal(reply.success, true);
    assert.equal(reply.result.pong, true);
  }

  async function askFromPopup(id, command, params) {
    host.stdin.write(frame(JSON.stringify({ id, command, params })));
    const reply = await nextFrame();
    assert.equal(reply.id, id);
    return reply;
  }

  it('shows the popup the running loop of any session and stops only that one', async () => {
    const authToken = readFileSync(join(dir, 'claudezilla-auth.token'), 'utf8').trim();
    const fromAgent = async (command, params) => {
      const socket = createConnection(join(dir, 'claudezilla.sock'));
      await once(socket, 'connect');
      const answer = once(socket, 'data');
      socket.write(JSON.stringify({ command, params, authToken }) + '\n');
      const [data] = await answer;
      socket.destroy();
      return JSON.parse(data.toString('utf-8')).result;
    };
    assert.equal((await askFromPopup('l0', 'getLoopState', {})).result.active, false);
    await fromAgent('startLoop', { prompt: 'first', sessionId: 'agent-1' });
    await fromAgent('startLoop', { prompt: 'second', sessionId: 'agent-2' });

    const shown = (await askFromPopup('l1', 'getLoopState', {})).result;
    assert.equal(shown.prompt, 'first');
    await askFromPopup('l2', 'stopLoop', { sessionId: shown.sessionId });
    assert.equal((await fromAgent('getLoopState', { sessionId: 'agent-1' })).active, false);
    assert.equal((await fromAgent('getLoopState', { sessionId: 'agent-2' })).active, true);
    assert.equal((await askFromPopup('l3', 'getLoopState', {})).result.prompt, 'second');
    // Add-ons up to 0.7.8 send no session ID.
    await askFromPopup('l4', 'stopLoop', {});
    assert.equal((await fromAgent('getLoopState', { sessionId: 'agent-2' })).active, false);
  });

  it('answers an unknown extension request instead of leaving it waiting', async () => {
    const reply = await askFromPopup('u1', 'noSuchCommand');
    assert.equal(reply.success, false);
  });

  it('keeps running after a malformed frame', async () => {
    host.stdin.write(frame('not json'));
    await assertHostAnswersPing('p1');
  });

  it('fails only the request whose reply is too large', async () => {
    const authToken = readFileSync(join(dir, 'claudezilla-auth.token'), 'utf8').trim();
    const socket = createConnection(join(dir, 'claudezilla.sock'));
    await once(socket, 'connect');
    const answer = once(socket, 'data');
    socket.write(JSON.stringify({ command: 'getContent', params: {}, authToken }) + '\n');

    const forwarded = await nextFrame();
    assert.equal(forwarded.command, 'getContent');
    const body = Buffer.alloc(MAX_INBOUND_BYTES + 1, 'x');
    body.write(`{"id":"${forwarded.id}","success":true,"result":"`);
    host.stdin.write(frame(body));

    const [data] = await answer;
    const response = JSON.parse(data.toString('utf-8'));
    assert.equal(response.success, false);
    assert.match(response.error, /^RESPONSE_TOO_LARGE/);
    socket.destroy();

    await assertHostAnswersPing('p2');
  });
});
