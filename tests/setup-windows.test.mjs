// Windows behavior, tested on every platform with an injected platform and registry.

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { batchCommandLine, findNode, runCommand } from '../setup/commands.mjs';
import { createContext } from '../setup/context.mjs';
import { parseWrapper, windowsWrapper } from '../setup/helper.mjs';
import { makeSandbox, onWindows, readJson, write } from './setup-helpers.mjs';

const KEY = 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\claudezilla';

describe('setup on Windows', () => {
  let box;
  beforeEach(() => { box = makeSandbox({ platform: 'win32' }); });
  afterEach(() => box.remove());

  it('installs, registers through the registry, checks and uninstalls', () => {
    const result = box.run(['setup']);
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(readJson(box.env.STUB_REGISTRY), { [KEY]: box.manifest });

    // Outside the helper folder: a running host works in the wrapper's folder,
    // and Windows would refuse to rename the helper around it.
    const wrapper = join(box.dataDir, 'host.bat');
    assert.equal(readJson(box.manifest).path, wrapper);
    assert.equal(parseWrapper(readFileSync(wrapper, 'utf8')).host, join(box.helper, 'host', 'index.js'));
    assert.ok(!existsSync(join(box.helper, 'host', 'run.sh')));
    assert.deepEqual(readJson(box.claudeConfig).mcpServers.claudezilla.args, [box.server]);

    const strict = box.run(['status', '--strict']);
    assert.equal(strict.code, 0, strict.output);
    write(box.env.STUB_REGISTRY, {});
    assert.match(box.run(['status', '--strict']).output, /registry key/);

    assert.equal(box.run(['setup']).code, 0);
    write(join(box.dataDir, 'auth.token'), 'live token');
    const removed = box.run(['uninstall']);
    assert.equal(removed.code, 0, removed.output);
    assert.deepEqual(readJson(box.env.STUB_REGISTRY), {});
    assert.deepEqual(readdirSync(box.dataDir), ['auth.token']);
    assert.ok(!existsSync(dirname(box.manifest)));
  });

  it('recognizes a server path written with forward slashes by the old installer', () => {
    const old = 'C:/Users/me/claudezilla/mcp/server.js';
    write(box.claudeConfig, { mcpServers: { claudezilla: { type: 'stdio', command: 'node', args: [old, '--tools', 'lazy'], env: { A: '1' } } } });
    assert.equal(box.run(['setup']).code, 0);
    assert.deepEqual(readJson(box.claudeConfig).mcpServers.claudezilla, {
      type: 'stdio', command: 'node', args: [box.server, '--tools', 'lazy'], env: { A: '1' },
    });
  });

  it('starts the host through the wrapper from a path with spaces and accents', { skip: !onWindows && 'needs cmd.exe' }, () => {
    const dir = join(box.base, 'Zoë 100% (x86) & co');
    const host = write(join(dir, 'index.js'), 'process.stdin.on("data", (d) => process.stdout.write(process.argv[2] + d));');
    const wrapper = write(join(box.base, 'host.bat'), windowsWrapper(process.execPath, host));
    const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${wrapper}" "arg one""`], {
      input: ' from stdin', encoding: 'utf8', windowsVerbatimArguments: true,
    });
    assert.equal(result.stdout, 'arg one from stdin', result.stderr);
  });

  it('passes arguments through a .cmd file unchanged', { skip: !onWindows && 'needs cmd.exe' }, () => {
    const echo = write(join(box.base, 'echo.mjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
    const command = write(join(box.base, 'my tool.cmd'), `@"${process.execPath}" "${echo}" %*\r\n`);
    const args = ['plain', '{"a":"b \\"c\\" & | < > ^ (d) !e!","p":"C:\\\\x y\\\\"}', 'trailing\\'];
    assert.deepEqual(JSON.parse(runCommand(command, args).stdout), args);
  });
});

describe('host.bat', () => {
  it('quotes paths, escapes percent signs and falls back to node on PATH', () => {
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const host = 'C:\\Users\\100% me\\claudezilla\\helper\\host\\index.js';
    const text = windowsWrapper(node, host);
    assert.equal(text, [
      '@echo off',
      'set "CLAUDEZILLA_NODE=C:\\Program Files\\nodejs\\node.exe"',
      'if not exist "%CLAUDEZILLA_NODE%" set "CLAUDEZILLA_NODE=node"',
      '"%CLAUDEZILLA_NODE%" "C:\\Users\\100%% me\\claudezilla\\helper\\host\\index.js" %*',
      '',
    ].join('\r\n'));
    assert.deepEqual(parseWrapper(text), { node, host });
  });

  it('switches to UTF-8 only when a path needs it', () => {
    assert.match(windowsWrapper('C:\\node.exe', 'C:\\Users\\Zoë\\index.js'), /^@echo off\r\nchcp 65001 >nul\r\n/);
  });

  it('reads the wrapper of the old installer', () => {
    assert.deepEqual(parseWrapper('@echo off\r\n"C:\\node.exe" "C:\\clone\\host\\index.js" %*\r\n'), {
      node: 'C:\\node.exe', host: 'C:\\clone\\host\\index.js',
    });
  });
});

describe('batchCommandLine', () => {
  it('escapes quotes and shell characters for cmd.exe and for the batch file', () => {
    assert.equal(batchCommandLine('C:\\a b\\claude.cmd', ['mcp', '{"a":"&"}']),
      'C:\\a^ b\\claude.cmd ^^^"mcp^^^" ^^^"{\\^^^"a\\^^^":\\^^^"^^^&\\^^^"}^^^"');
  });
});

describe('findNode', { skip: onWindows && 'needs links without administrator rights' }, () => {
  let box;
  beforeEach(() => { box = makeSandbox(); });
  afterEach(() => box.remove());

  function nodeIn(...parts) {
    const dir = join(box.base, ...parts);
    mkdirSync(dir, { recursive: true });
    symlinkSync(process.execPath, join(dir, 'node'));
    return join(dir, 'node');
  }
  const find = (...nodes) => findNode(createContext({ home: box.home, env: { PATH: nodes.map(dirname).join(delimiter) } }));

  it('prefers a path without a version number and ignores npx folders', () => {
    const npx = nodeIn('project', 'node_modules', '.bin');
    const cellar = nodeIn('Cellar', 'node', '24.1.0', 'bin');
    const stable = nodeIn('stable', 'bin');
    assert.equal(find(npx, cellar, stable), stable);
    assert.equal(find(npx, cellar), cellar);
  });

  it('skips a Node that does not start or is too old', () => {
    const broken = join(write(join(box.base, 'broken', 'node'), '#!/bin/sh\nexit 1\n'));
    const old = write(join(box.base, 'old', 'node'), '#!/bin/sh\necho 16.20.0\n');
    spawnSync('chmod', ['755', broken, old]);
    const stable = nodeIn('stable', 'bin');
    assert.equal(find(broken, old, stable), stable);
  });
});
