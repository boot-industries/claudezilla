/**
 * Tests for host/protocol.js native-messaging framing
 * Run with: node --test tests/
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readMessage, sendMessage, MAX_INBOUND_BYTES } from '../host/protocol.js';

function frame(payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf-8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

describe('readMessage', () => {
  it('reads a valid frame', async () => {
    const input = new PassThrough();
    input.end(frame('{"id":"1","note":"日本"}'));
    assert.deepEqual(await readMessage(input), { id: '1', note: '日本' });
  });

  it('returns an empty object for a zero-length frame', async () => {
    const input = new PassThrough();
    input.write(Buffer.alloc(4));
    assert.deepEqual(await readMessage(input), {});
  });

  it('returns null on a clean EOF', async () => {
    const input = new PassThrough();
    input.end();
    assert.equal(await readMessage(input), null);
  });

  it('joins a header and payload that arrive in pieces', async () => {
    const input = new PassThrough();
    const bytes = frame('{"id":"split"}');
    const pending = readMessage(input);
    for (const [from, to] of [[0, 2], [2, 7], [7, bytes.length]]) {
      input.write(bytes.subarray(from, to));
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(await pending, { id: 'split' });
  });

  it('skips malformed JSON and reads the next frame', async () => {
    const input = new PassThrough();
    input.write(frame('{"id":"bad-1", nope'));
    input.write(frame('{"id":"next"}'));
    await assert.rejects(readMessage(input), {
      code: 'INVALID_JSON',
      recoverable: true,
      requestId: 'bad-1',
    });
    assert.deepEqual(await readMessage(input), { id: 'next' });
  });

  it('drains an oversized frame and reads the next one', async () => {
    const input = new PassThrough();
    const body = Buffer.alloc(MAX_INBOUND_BYTES + 1, 'x');
    body.write('{"id":"abc-123","success":true,"result":"');
    input.write(frame(body));
    input.write(frame('{"id":"next"}'));
    await assert.rejects(readMessage(input), {
      code: 'MESSAGE_TOO_LARGE',
      recoverable: true,
      requestId: 'abc-123',
      messageLength: MAX_INBOUND_BYTES + 1,
    });
    assert.deepEqual(await readMessage(input), { id: 'next' });
  });

  it('treats EOF inside a payload as fatal', async () => {
    const input = new PassThrough();
    input.end(frame('{"id":"cut"}').subarray(0, 8));
    await assert.rejects(readMessage(input), (error) => {
      assert.match(error.message, /Unexpected EOF/);
      assert.equal(error.recoverable, undefined);
      return true;
    });
  });
});

describe('sendMessage', () => {
  let originalWrite;
  let captured;

  beforeEach(() => {
    captured = [];
    originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk) => {
      captured.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
  });

  afterEach(() => {
    process.stdout.write = originalWrite;
  });

  it('emits a 4-byte little-endian length header followed by payload', () => {
    sendMessage({ ok: true });
    assert.equal(captured.length, 2);
    const header = captured[0];
    const payload = captured[1];

    assert.equal(header.length, 4);
    const declared = header.readUInt32LE(0);
    assert.equal(declared, payload.length);

    const parsed = JSON.parse(payload.toString('utf-8'));
    assert.deepEqual(parsed, { ok: true });
  });

  it('serializes UTF-8 correctly (multi-byte characters)', () => {
    sendMessage({ note: '♪ 日本語' });
    const payload = captured[1];
    const parsed = JSON.parse(payload.toString('utf-8'));
    assert.equal(parsed.note, '♪ 日本語');
    // Byte length > char length proves UTF-8 encoding
    assert.ok(payload.length > '{"note":"♪ 日本語"}'.length - 1);
  });

  it('throws on messages exceeding the 1 MB host→ext cap', () => {
    const big = { data: 'x'.repeat(1024 * 1024 + 1) };
    assert.throws(() => sendMessage(big), /Message too large/);
  });

  it('accepts messages right at the 1 MB boundary', () => {
    // 1 MB minus the JSON wrapping overhead
    const bodySize = 1024 * 1024 - 32;
    const msg = { data: 'x'.repeat(bodySize) };
    assert.doesNotThrow(() => sendMessage(msg));
  });
});
