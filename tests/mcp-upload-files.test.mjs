import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, parse } from 'node:path';
import { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES, readUploadFiles, uploadChunks, uploadRoots } from '../mcp/upload-files.js';

const SERVER_JS = new URL('../mcp/server.js', import.meta.url).pathname;
const POSIX_ONLY = { skip: process.platform === 'win32' };

let dir; // allowed
let outside;
before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'clz-upload-')));
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'clz-outside-')));
  writeFileSync(join(outside, 'private.txt'), 'private');
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
const file = (name, content = name) => {
  writeFileSync(join(dir, name), content);
  return join(dir, name);
};

describe('uploadRoots', () => {
  it('allows the working directory, but not the home directory or the file system root', () => {
    assert.ok(uploadRoots({ env: {}, cwd: outside }).includes(outside));
    assert.ok(!uploadRoots({ env: {}, cwd: dir, home: dir }).includes(dir));
    const root = parse(dir).root;
    assert.ok(!uploadRoots({ env: {}, cwd: root }).includes(root));
  });

  it('adds the directories of CLAUDEZILLA_UPLOAD_DIRS that exist, expanding ~', () => {
    mkdirSync(join(dir, 'docs'), { recursive: true });
    const env = { CLAUDEZILLA_UPLOAD_DIRS: ['~/docs', outside, join(dir, 'missing'), ''].join(delimiter) };
    const roots = uploadRoots({ env, cwd: homedir(), home: dir });
    assert.ok(roots.includes(join(dir, 'docs')));
    assert.ok(roots.includes(outside));
    assert.ok(!roots.includes(join(dir, 'missing')));
    assert.ok(!roots.includes(dir));
  });
});

describe('readUploadFiles', () => {
  it('reads name, type, time and bytes', () => {
    const [a, b] = readUploadFiles([file('Zápis 1.ODT', 'abc'), file('data.unknown', '')], [dir]);
    assert.deepEqual([a.name, a.type, a.bytes.toString()], ['Zápis 1.ODT', 'application/vnd.oasis.opendocument.text', 'abc']);
    assert.ok(Math.abs(a.lastModified - Date.now()) < 60000);
    assert.deepEqual([b.type, b.bytes.length], ['', 0]);
  });

  it('refuses files outside of the allowed directories, however they are reached', () => {
    const target = join(outside, 'private.txt');
    assert.throws(() => readUploadFiles([target], [dir]), /Not allowed to upload .*CLAUDEZILLA_UPLOAD_DIRS/);
    assert.throws(() => readUploadFiles([join(dir, '..', outside.slice(parse(outside).dir.length), 'private.txt')], [dir]), /Not allowed/);
    // A sibling that only shares the prefix of the name
    assert.throws(() => readUploadFiles([target], [outside.slice(0, -1)]), /Not allowed/);
  });

  it('refuses a symlink that leads out', POSIX_ONLY, () => {
    symlinkSync(join(outside, 'private.txt'), join(dir, 'link.txt'));
    assert.throws(() => readUploadFiles([join(dir, 'link.txt')], [dir]), /Not allowed/);
  });

  it('refuses hidden files and folders inside an allowed directory, unless that folder is allowed itself', () => {
    mkdirSync(join(dir, '.config'), { recursive: true });
    writeFileSync(join(dir, '.config', 'key.txt'), 'x');
    assert.throws(() => readUploadFiles([file('.env')], [dir]), /hidden files/);
    assert.throws(() => readUploadFiles([join(dir, '.config', 'key.txt')], [dir]), /hidden files/);
    assert.equal(readUploadFiles([join(dir, '.config', 'key.txt')], [dir, join(dir, '.config')]).length, 1);
  });

  it('refuses what is not a file, too much data and bad arguments', () => {
    const big = file('big.bin', '');
    truncateSync(big, MAX_UPLOAD_BYTES);
    assert.throws(() => readUploadFiles([big, file('one.txt', '1')], [dir]), /limit is 50 MB/);
    assert.throws(() => readUploadFiles([dir], [parse(dir).dir]), /Not a regular file/);
    assert.throws(() => readUploadFiles([join(dir, 'nope')], [dir]), /File not found/);
    for (const bad of [undefined, [], 'a.txt', [1], ['']]) assert.throws(() => readUploadFiles(bad, [dir]), /paths/);
  });
});

describe('uploadChunks', () => {
  it('splits files into pieces that fit a native message and add up to the file', () => {
    const bytes = Buffer.alloc(UPLOAD_CHUNK_BYTES * 2 + 1, 'xyz');
    const chunks = [...uploadChunks([{ bytes: Buffer.alloc(0) }, { bytes }])];
    assert.deepEqual(chunks.map((c) => [c.file, c.index]), [[1, 0], [1, 1], [1, 2]]);
    assert.ok(chunks.every((c) => JSON.stringify(c).length < 1024 * 1024 - 1024));
    assert.ok(Buffer.concat(chunks.map((c) => Buffer.from(c.data, 'base64'))).equals(bytes));
  });
});

describe('firefox_upload_file', POSIX_ONLY, () => {
  // Fake host: records the commands and answers from `reply`.
  async function callTool(reply, args) {
    const ipc = mkdtempSync(join(tmpdir(), 'clz-up-'));
    writeFileSync(join(ipc, 'claudezilla-auth.token'), 'x'.repeat(64), { mode: 0o600 });
    const received = [];
    const host = createServer((socket) => {
      let buffer = '';
      socket.on('error', () => {});
      socket.on('data', (data) => {
        buffer += data;
        if (!buffer.includes('\n')) return;
        const { command, params } = JSON.parse(buffer);
        if (command.startsWith('upload')) received.push({ command, params });
        socket.end(JSON.stringify(reply(command)) + '\n');
      });
    });
    await new Promise((resolve) => host.listen(join(ipc, 'claudezilla.sock'), resolve));
    const child = spawn(process.execPath, [SERVER_JS], {
      cwd: dir, env: { ...process.env, CLAUDEZILLA_IPC_DIR: ipc, CLAUDEZILLA_TOOL_MODE: '' }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    try {
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no response from the MCP server')), 10000);
        let buffer = '';
        child.stdout.on('data', (chunk) => {
          buffer += chunk;
          const line = buffer.split('\n').slice(0, -1).find((l) => JSON.parse(l).id === 2);
          if (line) { clearTimeout(timer); resolve(JSON.parse(line)); }
        });
        const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
        send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/call', params: { name: 'firefox_upload_file', arguments: args } });
      });
      return { received, isError: !!response.result.isError, text: response.result.content[0].text };
    } finally {
      child.kill();
      host.close();
      rmSync(ipc, { recursive: true, force: true });
    }
  }

  it('sends the pieces first, then the target, and never the paths', async () => {
    file('two.bin', Buffer.alloc(UPLOAD_CHUNK_BYTES + 5, 7));
    const { received, isError, text } = await callTool(() => ({ success: true, result: { method: 'input' } }), { selector: '#f', paths: ['two.bin'] });
    assert.equal(isError, false, text);
    assert.deepEqual(received.map((r) => r.command), ['uploadChunk', 'uploadChunk', 'uploadFile']);
    const { uploadId, agentId, selector, files, paths } = received[2].params;
    assert.ok(received.every((r) => r.params.uploadId === uploadId && r.params.agentId === agentId));
    assert.equal(selector, '#f');
    assert.equal(paths, undefined);
    assert.deepEqual(files.map(({ name, type, size }) => ({ name, type, size })), [{ name: 'two.bin', type: '', size: UPLOAD_CHUNK_BYTES + 5 }]);
  });

  it('explains an add-on or host that does not know the command, also for an empty file', async () => {
    for (const [content, error] of [['x', 'Command not allowed: uploadChunk'], ['', 'Unknown command: uploadFile']]) {
      file('small.txt', content);
      const { isError, text } = await callTool(() => ({ success: false, error }), { selector: '#f', paths: ['small.txt'] });
      assert.equal(isError, true);
      assert.match(text, /too old to receive files/);
    }
  });

  it('sends nothing when a file is refused', async () => {
    const { received, isError, text } = await callTool(() => ({ success: true, result: {} }), { selector: '#f', paths: [file('.env')] });
    assert.equal(isError, true);
    assert.match(text, /hidden files/);
    assert.deepEqual(received, []);
  });
});
