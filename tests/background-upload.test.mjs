import { readFileSync } from 'node:fs';
import { File } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const backgroundSource = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');

// background.js with one attached tab (42) and a content script that records
// the files it is given.
async function createHarness() {
  const noEvent = { addListener() {}, removeListener() {} };
  const responses = new Map();
  const uploads = [];
  const timers = [];
  let onNativeMessage;
  const tab = { id: 42, windowId: 7, url: 'https://example.test/', title: '', active: true };
  const context = vm.createContext({
    browser: {
      storage: { local: { async get() { return {}; }, async set() {} }, onChanged: noEvent },
      runtime: {
        connectNative: () => ({
          onMessage: { addListener(listener) { onNativeMessage = listener; } },
          onDisconnect: noEvent,
          postMessage(message) { responses.get(message.id)?.(message); },
        }),
        getManifest: () => ({ version: 'test' }),
        getURL: (path) => `moz-extension://test/${path}`,
        onMessage: noEvent,
        onInstalled: noEvent,
      },
      extension: { async isAllowedIncognitoAccess() { return true; } },
      webRequest: { onBeforeRequest: noEvent, onCompleted: noEvent, onErrorOccurred: noEvent },
      windows: { onRemoved: noEvent, async getAll() { return []; } },
      tabs: {
        onRemoved: noEvent, onUpdated: noEvent, onActivated: noEvent,
        async get() { return tab; },
        async query() { return [tab]; },
        async sendMessage(tabId, { action, params }) {
          if (action === 'uploadFile') uploads.push(params);
          return { success: true, result: { method: 'input' } };
        },
      },
      browserAction: {},
    },
    console: { log() {}, error() {}, warn() {} },
    crypto: { randomUUID },
    navigator: { userAgent: 'test' },
    URL,
    File,
    atob,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    clearTimeout() {},
    structuredClone,
  });
  // Firefox 133+ has it; Node only from version 25
  vm.runInContext('Uint8Array.fromBase64 ??= (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));', context);
  vm.runInContext(backgroundSource, context, { filename: 'extension/background.js' });

  const command = (name, params) => new Promise((resolve) => {
    const id = randomUUID();
    responses.set(id, resolve);
    onNativeMessage({ id, type: 'command', command: name, params });
  });
  await command('attachTab', { tabId: 42, agentId: 'agent-a' });
  const chunk = (file, index, text, extra = {}) => command('uploadChunk', {
    uploadId: 'u1', agentId: 'agent-a', file, index, data: Buffer.from(text).toString('base64'), ...extra,
  });
  const upload = (files, extra = {}) => command('uploadFile', { uploadId: 'u1', agentId: 'agent-a', tabId: 42, selector: '#f', files, ...extra });
  return { chunk, upload, uploads, timers };
}

const meta = (name, size) => ({ name, size, type: 'text/plain', lastModified: 1700000000000 });

describe('file uploads in the background script', () => {
  it('assembles the pieces in order, whatever order and however often they came', async () => {
    const h = await createHarness();
    await h.chunk(1, 1, 'world');
    await h.chunk(1, 0, 'hello ');
    await h.chunk(1, 0, 'hello ');
    const response = await h.upload([meta('empty.txt', 0), meta('hello.txt', 11)]);

    assert.equal(response.success, true, response.error);
    const [{ files, selector, uploadId }] = h.uploads;
    assert.equal(selector, '#f');
    assert.equal(uploadId, undefined);
    assert.deepEqual([...files].map((f) => [f.name, f.type, f.lastModified, f.size]), [
      ['empty.txt', 'text/plain', 1700000000000, 0],
      ['hello.txt', 'text/plain', 1700000000000, 11],
    ]);
    assert.equal(await files[1].text(), 'hello world');
  });

  it('refuses an incomplete upload and forgets the pieces once used', async () => {
    const h = await createHarness();
    await h.chunk(0, 1, 'world');
    const incomplete = await h.upload([meta('a.txt', 11)]);
    assert.match(incomplete.error, /Upload incomplete: a.txt has 0 of 11 bytes/);

    await h.chunk(0, 0, 'once');
    assert.equal((await h.upload([meta('a.txt', 4)])).success, true);
    assert.match((await h.upload([meta('a.txt', 4)])).error, /Upload incomplete/);
    assert.equal(h.uploads.length, 1);
  });

  it('keeps uploads of different agents apart', async () => {
    const h = await createHarness();
    await h.chunk(0, 0, 'mine');
    assert.match((await h.chunk(0, 1, 'x', { agentId: 'agent-b' })).error, /^OWNERSHIP/);
    assert.match((await h.upload([meta('a.txt', 4)], { agentId: 'agent-b' })).error, /^OWNERSHIP/);
    assert.equal((await h.upload([meta('a.txt', 4)])).success, true);
  });

  it('drops the pieces of an upload that stops', async () => {
    const h = await createHarness();
    await h.chunk(0, 0, 'gone');
    h.timers.filter((t) => t.delay === 60000).at(-1).callback();
    assert.match((await h.upload([meta('a.txt', 4)])).error, /Upload incomplete/);
  });
});
