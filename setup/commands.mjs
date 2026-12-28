/** Running other programs, and finding them on PATH. */

import { spawnSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** Node versions the host and the MCP server support. */
const MIN_NODE = [18, 17];

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/**
 * Build a cmd.exe command line that runs a batch file with exact arguments.
 *
 * Node refuses to start .cmd files without a shell. The arguments are parsed
 * twice, by cmd.exe and by the %* inside the batch file, so they are escaped
 * twice.
 */
export function batchCommandLine(file, args) {
  const escaped = args.map((arg) => {
    const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
    return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
  });
  return [file.replace(CMD_META, '^$1'), ...escaped].join(' ');
}

/**
 * Run a program to completion without a shell.
 * @returns {{ok: boolean, stdout: string, message: string}}
 */
export function runCommand(file, args, { cwd, env = process.env, timeout = 60000 } = {}) {
  const options = {
    cwd,
    env,
    timeout,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  };
  const batch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
  const result = batch
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${batchCommandLine(file, args)}"`], {
      ...options,
      windowsVerbatimArguments: true,
    })
    : spawnSync(file, args, options);
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? '',
    message: result.error?.message || (result.stderr || result.stdout || '').trim(),
  };
}

function isExecutable(file, windows) {
  try {
    if (!statSync(file).isFile()) return false;
    if (!windows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every match for a program on PATH, in order.
 *
 * npx and npm put node_modules/.bin folders in front of PATH. Those belong to
 * whatever project the command was started in, so they are ignored.
 */
export function findAllOnPath(ctx, name) {
  const extensions = ctx.windows
    ? (ctx.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase())
    : [''];
  const found = [];
  for (const dir of (ctx.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(dir) || /[\\/]node_modules([\\/]|$)/.test(dir)) continue;
    for (const ext of extensions) {
      const file = join(dir, name + ext);
      if (isExecutable(file, ctx.windows)) found.push(file);
    }
  }
  return found;
}

export function findOnPath(ctx, name) {
  return findAllOnPath(ctx, name)[0] ?? null;
}

/** Can this Node start from Firefox, and is it new enough? */
function nodeWorks(ctx, file) {
  // Firefox started from the desktop has a minimal PATH. A version manager shim
  // that needs more than that would fail there, so test under the same terms.
  const env = ctx.windows ? ctx.env : { HOME: ctx.home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const result = ctx.run(file, ['-p', 'process.versions.node'], { cwd: ctx.home, env, timeout: 15000 });
  if (!result.ok) return false;
  const [major, minor] = result.stdout.trim().split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/**
 * The Node to write into the host wrapper.
 *
 * process.execPath is the last choice: with Homebrew, nvm and others it holds a
 * version number and disappears on the next upgrade.
 */
export function findNode(ctx) {
  const stable = [];
  const versioned = [];
  for (const file of findAllOnPath(ctx, 'node')) {
    if (/[\\/]fnm_multishells[\\/]/.test(file)) {
      versioned.push(realpathSync(file)); // the link itself lives only as long as the shell
    } else if (/[\\/]v?\d+\.\d+[^\\/]*[\\/]/.test(file)) {
      versioned.push(file);
    } else {
      stable.push(file);
    }
  }
  return [...stable, ...versioned, process.execPath].find((file) => nodeWorks(ctx, file)) ?? null;
}

/**
 * Run a short critical section without letting Ctrl-C stop it halfway.
 * The section must be synchronous.
 */
export function withSignalsHeld(fn) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const hold = () => {};
  for (const signal of signals) process.on(signal, hold);
  try {
    return fn();
  } finally {
    for (const signal of signals) process.off(signal, hold);
  }
}
