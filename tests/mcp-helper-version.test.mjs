import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { helperNotice, isOlderVersion, SETUP_COMMAND } from '../mcp/helper-version.js';

const SERVER_JS = fileURLToPath(new URL('../mcp/server.js', import.meta.url));
const MCP_VERSION = JSON.parse(
  readFileSync(new URL('../mcp/package.json', import.meta.url), 'utf8')
).version;

describe('helper version comparison', () => {
  it('compares numerically and ignores unknown versions', () => {
    assert.equal(isOlderVersion('0.7.9', '0.7.10'), true);
    assert.equal(isOlderVersion('0.7.10', '0.7.9'), false);
    assert.equal(isOlderVersion('0.7.9', '0.7.9'), false);
    assert.equal(isOlderVersion('0.7', '0.7.1'), true);
    assert.equal(isOlderVersion('0.7.9', undefined), false);
    assert.equal(isOlderVersion(undefined, '0.7.9'), false);
  });

  it('asks for setup when the installed helper is old, for a restart when only the session is', () => {
    const old = helperNotice({ running: '0.7.9', installed: '0.7.9', extension: '0.8.0' });
    assert.ok(old.includes(SETUP_COMMAND));
    const updated = helperNotice({ running: '0.7.9', installed: '0.8.0', extension: '0.8.0' });
    assert.ok(!updated.includes(SETUP_COMMAND));
    assert.match(updated, /restart this agent session/);
    assert.equal(helperNotice({ running: '0.8.0', installed: '0.8.0', extension: '0.7.9' }), null);
  });
});

// Runs `calls` in order against a fake host whose add-on reports `extension`.
async function callTools(extension, calls) {
  const dir = mkdtempSync(join(tmpdir(), 'clz-ver-'));
  writeFileSync(join(dir, 'claudezilla-auth.token'), 'x'.repeat(64), { mode: 0o600 });
  let versionRequests = 0;
  const host = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', (data) => {
      const { command } = JSON.parse(data);
      if (command === 'version') versionRequests += 1;
      const result = command === 'version' ? { extension } : { tabId: 1 };
      socket.end(JSON.stringify({ success: true, result }) + '\n');
    });
  });
  await new Promise((resolve) => host.listen(join(dir, 'claudezilla.sock'), resolve));
  const child = spawn(process.execPath, [SERVER_JS], {
    env: { ...process.env, CLAUDEZILLA_IPC_DIR: dir, CLAUDEZILLA_AUTOSTART_CMD: '', CLAUDEZILLA_TOOL_MODE: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const waiting = new Map();
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const request = (method, params) => new Promise((resolve) => {
    waiting.set(++id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    await request('initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    });
    const results = [];
    for (const name of calls) results.push((await request('tools/call', { name, arguments: {} })).result);
    return { results, versionRequests };
  } finally {
    child.kill();
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('helper notice in tool results', { skip: process.platform === 'win32' }, () => {
  it('appears once, after the result, when the add-on is newer', async () => {
    const { results, versionRequests } = await callTools('99.0.0', ['firefox_get_tabs', 'firefox_get_tabs']);
    assert.equal(results[0].content.length, 2);
    assert.ok(results[0].content[1].text.includes(SETUP_COMMAND));
    assert.equal(results[1].content.length, 1);
    assert.equal(versionRequests, 1);
  });

  it('stays silent when versions match, and firefox_diagnose reports the state', async () => {
    const { results } = await callTools(MCP_VERSION, ['firefox_get_tabs', 'firefox_diagnose']);
    assert.equal(results[0].content.length, 1);
    const same = JSON.parse(results[1].content[0].text);
    assert.equal(same.checks.find((c) => c.name === 'helper_version').status, 'ok');
    assert.equal(same.notice, undefined);

    const { results: [diagnosed] } = await callTools('99.0.0', ['firefox_diagnose']);
    const outdated = JSON.parse(diagnosed.content[0].text);
    assert.equal(outdated.checks.find((c) => c.name === 'helper_version').status, 'outdated');
    assert.ok(outdated.notice.includes(SETUP_COMMAND));
  });
});
