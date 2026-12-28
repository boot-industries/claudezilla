// Builds the real npm package, installs it with npx into an empty home folder
// and talks to the installed host and MCP server.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { buildPackage, checkPackedFiles, checkVersions } from '../scripts/build-package.mjs';
import { findOnPath } from '../setup/commands.mjs';
import { createContext } from '../setup/context.mjs';
import { makeSandbox, onWindows, readJson, write } from './setup-helpers.mjs';

/** Send one message, return the first reply that `parse` finds in the output. */
function ask(command, args, env, message, parse, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], ...options });
    let output = Buffer.alloc(0);
    let errors = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.stderr.on('data', (data) => { errors += data; });
    child.stdout.on('data', (data) => {
      output = Buffer.concat([output, data]);
      const reply = parse(output);
      if (reply === undefined) return;
      resolve(reply);
      child.stdin.end();
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`exited with ${code} before it replied: ${errors}`));
    });
    child.stdin.write(message);
  });
}

/** Start a native messaging host the way Firefox does. */
function askHost(wrapper, args, env, message) {
  const options = { cwd: dirname(wrapper) };
  if (!onWindows) return ask(wrapper, args, env, frame(message), parseFrame, options);
  const line = [wrapper, ...args].map((part) => `"${part}"`).join(' ');
  return ask(env.ComSpec, ['/d', '/s', '/c', `"${line}"`], env, frame(message), parseFrame, { ...options, windowsVerbatimArguments: true });
}

function installWithNpx(box, tarball) {
  const npx = findOnPath(createContext(), 'npx');
  const env = {
    ...box.env,
    PATH: [box.env.PATH, dirname(npx)].join(delimiter),
    npm_config_cache: join(box.base, 'empty npm cache'),
    npm_config_registry: 'http://127.0.0.1:9', // nothing may be downloaded
    npm_config_update_notifier: 'false',
  };
  // Without `file:` npx takes the path for a program to run.
  const result = spawnSync(npx, ['-y', `file:${tarball}`, 'setup'], { cwd: box.home, env, encoding: 'utf8' });
  return { code: result.status, output: result.stdout + result.stderr };
}

function frame(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

function parseFrame(buffer) {
  if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt32LE(0)) return undefined;
  return JSON.parse(buffer.subarray(4, 4 + buffer.readUInt32LE(0)));
}

describe('npm package', () => {
  let box;
  let built;
  before(() => {
    box = makeSandbox();
    built = buildPackage(join(box.base, 'dist'));
  });
  after(() => box.remove());

  it('bundles the MCP dependencies and leaves out development files', () => {
    const manifest = readJson(join(box.base, 'dist/npm/package.json'));
    assert.equal(manifest.name, 'claudezilla');
    assert.equal(manifest.version, built.version);
    assert.equal(manifest.scripts, undefined);
    assert.deepEqual(manifest.bundleDependencies, ['@modelcontextprotocol/sdk']);
    // Every locked runtime package is in the tarball.
    const lock = readJson(new URL('../mcp/package-lock.json', import.meta.url));
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path && !entry.dev && !entry.optional) assert.ok(built.files.includes(`${path}/package.json`), path);
    }
    assert.throws(() => checkPackedFiles([...built.files, 'host/run.sh']), /host\/run\.sh/);
    assert.throws(() => checkPackedFiles([...built.files, 'host/host.bat']), /host\/host\.bat/);
  });

  // On Windows the host always uses the same named pipe, so a developer's own
  // running host would be in the way.
  const pipeTaken = onWindows && !process.env.CI && 'runs on Windows only in CI';
  it('installs offline with npx, and the installed host and MCP server answer', { skip: pipeTaken }, async () => {
    // On Windows npx would register in the real registry, so the staged package runs with the fake one.
    const result = onWindows
      ? box.run(['setup'], { from: join(box.base, 'dist/npm') })
      : installWithNpx(box, built.tarball);
    assert.equal(result.code, 0, result.output);
    assert.equal(readJson(join(box.helper, 'host/package.json')).version, built.version);

    const wrapper = readJson(box.manifest).path;
    // The npx folders on PATH must not be recorded as the place of Node.
    if (!onWindows) assert.ok(readFileSync(wrapper, 'utf8').includes(join(box.bin, 'node')));

    const ipc = join(box.base, 'ipc');
    mkdirSync(ipc, { mode: 0o700 });
    const isolated = { ...box.env, CLAUDEZILLA_IPC_DIR: ipc };

    const version = await askHost(wrapper, [box.manifest, 'claudezilla@boot.industries'], isolated, { id: 'v1', command: 'version' });
    assert.equal(version.success, true);
    assert.equal(version.result.host, built.version);

    const lines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ].map((message) => `${JSON.stringify(message)}\n`).join('');
    const tools = await ask(process.execPath, [box.server], isolated, lines, (output) => output.toString().split('\n').slice(0, -1)
      .map((line) => JSON.parse(line)).find((message) => message.id === 2));
    assert.ok(tools.result.tools.some((tool) => tool.name === 'firefox_screenshot'));
  });
});

describe('checkVersions', () => {
  it('names the file that was forgotten in a release', () => {
    const box = makeSandbox();
    try {
      for (const file of ['extension/manifest.json', 'package.json', 'host/package.json', 'mcp/package.json']) {
        write(join(box.base, 'repo', file), { version: '1.2.3' });
      }
      write(join(box.base, 'repo/mcp/package-lock.json'), { version: '1.2.3', packages: { '': { version: '1.2.3' } } });
      assert.equal(checkVersions(join(box.base, 'repo')), '1.2.3');
      write(join(box.base, 'repo/host/package.json'), { version: '1.2.2' });
      assert.throws(() => checkVersions(join(box.base, 'repo')), /1\.2\.2 {2}host\/package\.json/);
    } finally {
      box.remove();
    }
  });
});
