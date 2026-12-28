// Shared by the setup tests: a package to install, a temporary home folder and
// a stub `claude`. Nothing here may touch the real home folder or registry.

import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageFiles } from '../scripts/build-package.mjs';

export const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
export const onWindows = process.platform === 'win32';
const RUNNER = join(REPO, 'tests', 'setup-runner.mjs');

export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

export function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
  return path;
}

const CLAUDE_STUB = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const home = process.env.STUB_HOME;
appendFileSync(join(home, 'claude-calls.log'), JSON.stringify(args) + '\\n');
const file = join(home, '.claude.json');
const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
config.mcpServers ??= {};
const [, action, , scope, name, json] = args;
if (scope !== 'user') process.exit(9);
if (action === 'remove') {
  if (!config.mcpServers[name]) { console.error('No MCP server named ' + name); process.exit(1); }
  delete config.mcpServers[name];
} else if (action === 'add-json') {
  if (process.env.STUB_FAIL_ADD) { console.error('stub: add failed'); process.exit(1); }
  if (config.mcpServers[name]) { console.error('already exists'); process.exit(1); }
  config.mcpServers[name] = JSON.parse(json);
  if (process.env.STUB_DROP_KEY) delete config.mcpServers[name][process.env.STUB_DROP_KEY];
} else process.exit(9);
writeFileSync(file, JSON.stringify(config, null, 2));
`;

/** Keeps config.toml the way codex does: `add` replaces the whole entry. */
export const CODEX_STUB = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const home = process.env.STUB_HOME;
appendFileSync(join(home, 'codex-calls.log'), JSON.stringify(args) + '\\n');
const dir = join(home, '.codex');
const file = join(dir, 'config.toml');
const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\\n') : [];
const ours = [];
const rest = [];
let inside = false;
for (const line of lines) {
  if (line.startsWith('[')) inside = line.startsWith('[mcp_servers.claudezilla');
  (inside ? ours : rest).push(line);
}
const [, action, name, ...options] = args;
if (name !== 'claudezilla') process.exit(9);
if (action === 'get') {
  if (ours.length === 0) { console.error("No MCP server named 'claudezilla' found."); process.exit(1); }
  const value = (key) => ours.find((line) => line.startsWith(key + ' = '))?.slice(key.length + 3);
  const url = value('url');
  const start = ours.indexOf('[mcp_servers.claudezilla.env]');
  const env = start === -1 ? null : Object.fromEntries(ours.slice(start + 1).filter((line) => line.includes(' = '))
    .map((line) => [line.slice(0, line.indexOf(' = ')), JSON.parse(line.slice(line.indexOf(' = ') + 3))]));
  console.log(JSON.stringify({ name, enabled: true, transport: url
    ? { type: 'streamable_http', url: JSON.parse(url) }
    : { type: 'stdio', command: JSON.parse(value('command')), args: JSON.parse(value('args') ?? '[]'), env, env_vars: [], cwd: null } }));
  process.exit(0);
}
if (process.env.STUB_FAIL_ADD && action === 'add') { console.error('stub: add failed'); process.exit(1); }
if (action === 'add') {
  const split = options.indexOf('--');
  const [command, ...rest_] = options.slice(split + 1);
  const env = options.slice(0, split).filter((_, i) => i % 2 === 1);
  rest.push('[mcp_servers.claudezilla]', 'command = ' + JSON.stringify(command), 'args = ' + JSON.stringify(rest_));
  if (env.length > 0) rest.push('[mcp_servers.claudezilla.env]', ...env.map((pair) => pair.slice(0, pair.indexOf('=')) + ' = ' + JSON.stringify(pair.slice(pair.indexOf('=') + 1))));
} else if (action !== 'remove') process.exit(9);
mkdirSync(dir, { recursive: true });
writeFileSync(file, rest.join('\\n'));
`;

/** An installable package without the real dependencies. */
export function makePackage(dir, version) {
  stageFiles(dir);
  write(join(dir, 'node_modules/@modelcontextprotocol/sdk/package.json'), { name: '@modelcontextprotocol/sdk' });
  if (version) {
    for (const file of ['package.json', 'host/package.json', 'mcp/package.json']) {
      write(join(dir, file), { ...readJson(join(dir, file)), version });
    }
  }
  return dir;
}

/** What `git clone` and the old installer left on a machine. */
export function makeClone(sandbox, name = 'old clone') {
  const clone = join(sandbox.home, name);
  write(join(clone, 'extension/manifest.json'), { version: '0.7.8' });
  write(join(clone, 'host/index.js'), '// host\n');
  write(join(clone, 'host/package.json'), { version: '0.7.8' });
  write(join(clone, 'mcp/server.js'), '// server\n');
  write(join(clone, 'plugin/skills/claudezilla-browser/SKILL.md'), 'old skill\n');
  const wrapper = write(join(clone, 'host/run.sh'), `#!/bin/bash\nexec "${process.execPath}" "${join(clone, 'host/index.js')}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return clone;
}

/**
 * A temporary home folder with a space in its path.
 *
 * @param {object} [options]
 * @param {string} [options.platform] - Platform the CLI should assume
 * @param {boolean} [options.claude] - Put a stub `claude` on PATH
 */
export function makeSandbox({ platform = process.platform, claude = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'clz-setup-')));
  const home = join(base, 'home folder');
  const bin = join(base, 'bin');
  mkdirSync(home);
  mkdirSync(bin);
  const windows = platform === 'win32';

  // Only this node and the system folders are on PATH, never a real `claude`.
  const path = [bin, ...(onWindows ? [dirname(process.execPath)] : ['/usr/bin', '/bin'])];
  if (!onWindows) symlinkSync(process.execPath, join(bin, windows ? 'node.exe' : 'node'));
  const stubs = join(base, 'stubs');
  /** Put a program on PATH that runs this module source. */
  const addProgram = (name, source) => {
    const stub = write(join(stubs, `${name}.mjs`), source);
    if (windows) write(join(bin, `${name}.cmd`), `@"${process.execPath}" "${stub}" %*\r\n`);
    else {
      write(join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${stub}' "$@"\n`);
      chmodSync(join(bin, name), 0o755);
    }
  };
  if (claude) addProgram('claude', CLAUDE_STUB);

  const env = {
    PATH: path.join(delimiter),
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    APPDATA: join(home, 'AppData', 'Roaming'),
    STUB_HOME: home,
    STUB_DIR: stubs,
    STUB_REGISTRY: join(base, 'registry.json'),
    STUB_PLATFORM: platform,
  };
  if (onWindows) Object.assign(env, { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT });

  const dataDir = windows ? join(env.LOCALAPPDATA, 'claudezilla') : join(home, '.claudezilla');
  const manifests = {
    win32: join(env.APPDATA, 'claudezilla', 'claudezilla.json'),
    darwin: join(home, 'Library/Application Support/Mozilla/NativeMessagingHosts/claudezilla.json'),
  };
  const sandbox = {
    base,
    home,
    bin,
    env,
    dataDir,
    helper: join(dataDir, 'helper'),
    server: join(dataDir, 'helper', 'mcp', 'server.js'),
    manifest: manifests[platform] ?? join(home, '.mozilla/native-messaging-hosts/claudezilla.json'),
    package: makePackage(join(base, 'package')),
    claudeConfig: join(home, '.claude.json'),
    settings: join(home, '.claude', 'settings.json'),
    ompConfig: join(home, '.omp', 'agent', 'mcp.json'),
    /** Run the CLI of a package as its own process. */
    run(args, { from = sandbox.package, extraEnv = {} } = {}) {
      // The runner replaces the registry (and the platform); elsewhere the real CLI runs.
      const script = platform === process.platform && !onWindows ? join(from, 'setup/cli.mjs') : RUNNER;
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd: base,
        env: { ...env, STUB_PACKAGE: from, ...extraEnv },
        encoding: 'utf8',
      });
      return { code: result.status, output: result.stdout + result.stderr };
    },
    addProgram,
    /** Arguments of every call to a stub that keeps a log. */
    calls(name) {
      const log = join(home, `${name}-calls.log`);
      return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    },
    claudeCalls: () => sandbox.calls('claude'),
    remove: () => rmSync(base, { recursive: true, force: true, maxRetries: 5 }),
  };
  return sandbox;
}
