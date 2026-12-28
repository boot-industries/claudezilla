/** Installing the helper folder and telling Firefox where the host is. */

import {
  accessSync, constants, copyFileSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { withSignalsHeld } from './commands.mjs';
import {
  copyTree, isDirectory, isLink, pathExists, readJson, readText, removeTree, renameWithRetry, writeFileAtomic,
} from './files.mjs';

const HOST_NAME = 'claudezilla';
const EXTENSION_ID = 'claudezilla@boot.industries';
const REGISTRY_KEY = 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\claudezilla';

const PACKAGE_FILES = ['package.json', 'LICENSE', 'README.md'];
const PACKAGE_FOLDERS = ['setup', 'host', 'mcp', 'plugin', 'install', 'node_modules'];
const LEFTOVER = /^helper\.(new|old)-(\d+)$/;

export const hostScript = (root) => join(root, 'host', 'index.js');
export const serverScript = (root) => join(root, 'mcp', 'server.js');
export const skillFolder = (root) => join(root, 'plugin', 'skills', 'claudezilla-browser');

/** Source checkouts hold the extension; the npm package and the helper do not. */
export function isCheckout(root) {
  return pathExists(join(root, 'extension', 'manifest.json'));
}

/** Version of the helper at `root`, or null when there is none. */
export function helperVersion(root) {
  const version = readJson(join(root, 'host', 'package.json'))?.data.version;
  return typeof version === 'string' ? version : null;
}

// ---------------------------------------------------------------------------
// Helper folder
// ---------------------------------------------------------------------------

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Finish or undo what an interrupted setup run left behind. */
function cleanUpInterruptedRun(ctx) {
  const { dataDir, helper } = ctx.paths;
  if (!isDirectory(dataDir)) return;
  const leftovers = readdirSync(dataDir)
    .map((name) => LEFTOVER.exec(name))
    .filter((match) => match && (Number(match[2]) === process.pid || !processIsAlive(Number(match[2]))));

  // Stopped between the two renames: the previous helper is complete, put it back.
  const previous = leftovers.find((match) => match[1] === 'old');
  if (previous && !pathExists(helper)) renameWithRetry(join(dataDir, previous[0]), helper);

  for (const [name] of leftovers) removeTree(join(dataDir, name));
}

/**
 * Copy the package into the helper folder.
 *
 * The copy is made next to the helper and swapped in by rename, so a run that
 * stops halfway leaves a complete helper behind. Processes started from the old
 * folder keep running: Node has already read their files.
 *
 * @returns {string|null} version of the helper that was there before
 */
export function installHelper(ctx, node) {
  const { dataDir, helper } = ctx.paths;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  cleanUpInterruptedRun(ctx);
  const before = helperVersion(helper);

  const staging = join(dataDir, `helper.new-${process.pid}`);
  const previous = join(dataDir, `helper.old-${process.pid}`);
  try {
    mkdirSync(staging);
    for (const name of PACKAGE_FILES) copyFileSync(join(ctx.packageRoot, name), join(staging, name));
    for (const name of PACKAGE_FOLDERS) copyTree(join(ctx.packageRoot, name), join(staging, name));
    if (!ctx.windows) writeWrapper(ctx, wrapperPath(ctx, staging), node, helper);

    withSignalsHeld(() => {
      const replacing = pathExists(helper);
      if (replacing) renameWithRetry(helper, previous);
      try {
        renameWithRetry(staging, helper);
      } catch (error) {
        if (replacing) renameSync(previous, helper);
        throw error;
      }
    });
  } catch (error) {
    removeTree(staging);
    throw error;
  }

  if (ctx.windows) writeWrapper(ctx, wrapperPath(ctx, helper), node, helper);
  try {
    removeTree(previous);
  } catch {
    ctx.note(`Could not delete ${ctx.show(previous)} yet. The next setup run removes it.`);
  }
  return before;
}

export function removeHelper(ctx) {
  cleanUpInterruptedRun(ctx);
  const existed = pathExists(ctx.paths.helper);
  removeTree(ctx.paths.helper);
  if (ctx.windows) rmSync(wrapperPath(ctx, ctx.paths.helper), { force: true });
  return existed;
}

// ---------------------------------------------------------------------------
// Host wrapper: the program Firefox starts
// ---------------------------------------------------------------------------

/**
 * On Windows the wrapper sits next to the helper folder, not in it. Firefox
 * starts the host with the wrapper's folder as working directory, and Windows
 * refuses to rename a folder that a running process works in.
 */
export function wrapperPath(ctx, root) {
  return ctx.windows ? join(ctx.paths.dataDir, 'host.bat') : join(root, 'host', 'run.sh');
}

const shellQuote = (text) => `'${text.replace(/'/g, "'\\''")}'`;
const shellUnquote = (text) => text.slice(1, -1).replace(/'\\''/g, "'");

export function posixWrapper(node, host) {
  return `#!/bin/sh
# Written by claudezilla setup. Firefox starts the Claudezilla host with this.
node=${shellQuote(node)}
host=${shellQuote(host)}

[ -x "$node" ] && exec "$node" "$host" "$@"

# That Node is gone, probably after an upgrade. Look in the usual places.
for node in \\
  "$(command -v node)" \\
  /opt/homebrew/bin/node \\
  /usr/local/bin/node \\
  /usr/bin/node \\
  /home/linuxbrew/.linuxbrew/bin/node \\
  /snap/bin/node \\
  "$HOME/.volta/bin/node" \\
  "$HOME/.local/bin/node" \\
  "$HOME/.local/share/mise/shims/node" \\
  "$HOME/.nvm/versions/node"/*/bin/node \\
  "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node \\
  "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node
do
  [ -x "$node" ] || continue
  # stdin carries the messages from Firefox, so the version check must not read it.
  "$node" -e 'var v = process.versions.node.split("."); process.exit(+v[0] > 18 || (+v[0] === 18 && +v[1] >= 17) ? 0 : 1)' \\
    </dev/null >/dev/null 2>&1 || continue
  exec "$node" "$host" "$@"
done

echo "Claudezilla: Node.js 18.17 or newer was not found. Install it, then run: npx -y claudezilla@latest setup" >&2
exit 127
`;
}

export function windowsWrapper(node, host) {
  const escape = (path) => path.replace(/%/g, '%%');
  return [
    '@echo off',
    // cmd.exe reads batch files in the system code page unless told otherwise.
    ...(/[^\x20-\x7e]/.test(node + host) ? ['chcp 65001 >nul'] : []),
    `set "CLAUDEZILLA_NODE=${escape(node)}"`,
    'if not exist "%CLAUDEZILLA_NODE%" set "CLAUDEZILLA_NODE=node"',
    `"%CLAUDEZILLA_NODE%" "${escape(host)}" %*`,
    '',
  ].join('\r\n');
}

/** The Node and host paths in a wrapper, also one written by the old installers. */
export function parseWrapper(text) {
  const node = /^node=('.*')$/m.exec(text);
  const host = /^host=('.*')$/m.exec(text);
  if (node && host) return { node: shellUnquote(node[1]), host: shellUnquote(host[1]) };

  const unescape = (path) => path.replace(/%%/g, '%');
  const batNode = /^set "CLAUDEZILLA_NODE=(.*)"\r?$/m.exec(text);
  const batHost = /^"%CLAUDEZILLA_NODE%" "(.*)" %\*\r?$/m.exec(text);
  if (batNode && batHost) return { node: unescape(batNode[1]), host: unescape(batHost[1]) };

  const old = /^(?:exec )?"(.+?)" "(.+?)" (?:"\$@"|%\*)\r?$/m.exec(text);
  return old ? { node: old[1], host: old[2] } : null;
}

export function writeWrapper(ctx, path, node, root) {
  const text = ctx.windows ? windowsWrapper(node, hostScript(root)) : posixWrapper(node, hostScript(root));
  writeFileAtomic(path, text, { mode: 0o755, followLink: false });
}

// ---------------------------------------------------------------------------
// Firefox native messaging manifest
// ---------------------------------------------------------------------------

function reg(ctx, args) {
  return ctx.run(join(ctx.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args);
}

/** Folder that the registered host belongs to, or null. */
export function registeredRoot(ctx) {
  const wrapper = readJson(ctx.paths.nativeManifest)?.data.path;
  if (typeof wrapper !== 'string') return null;
  const host = parseWrapper(readText(wrapper) ?? '')?.host;
  // A clone that is already deleted leaves no wrapper to read.
  return dirname(dirname(host ?? wrapper));
}

export function registerHost(ctx, wrapper) {
  const { nativeManifest } = ctx.paths;
  const manifest = {
    name: HOST_NAME,
    description: 'Claude Code Firefox browser automation bridge',
    path: wrapper,
    type: 'stdio',
    allowed_extensions: [EXTENSION_ID],
  };
  // The file is ours alone: replace a link instead of writing into a clone.
  writeFileAtomic(nativeManifest, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644, followLink: false });

  if (ctx.windows) {
    const result = reg(ctx, ['add', REGISTRY_KEY, '/ve', '/t', 'REG_SZ', '/d', nativeManifest, '/f']);
    if (!result.ok) throw new Error(`could not write the registry key ${REGISTRY_KEY}: ${result.message}`);
  }
}

export function unregisterHost(ctx) {
  const { nativeManifest } = ctx.paths;
  const existed = pathExists(nativeManifest);
  rmSync(nativeManifest, { force: true });
  if (ctx.windows) {
    if (existed && readdirSync(dirname(nativeManifest)).length === 0) rmdirSync(dirname(nativeManifest));
    if (reg(ctx, ['query', REGISTRY_KEY, '/ve']).ok) {
      const result = reg(ctx, ['delete', REGISTRY_KEY, '/f']);
      if (!result.ok) throw new Error(`could not remove the registry key ${REGISTRY_KEY}: ${result.message}`);
    }
  }
  return existed;
}

/**
 * Check the registration without starting the host: a second host would take
 * over the socket of the one Firefox is using.
 *
 * @returns {{problem: string|null, root: string|null, notes: string[]}}
 */
export function inspectHost(ctx) {
  const { nativeManifest } = ctx.paths;
  const notes = [];
  const broken = (problem, root = null) => ({ problem, root, notes });

  if (!pathExists(nativeManifest)) return broken(`not found: ${ctx.show(nativeManifest)}`);
  const manifest = readJson(nativeManifest)?.data;
  if (!manifest) return broken(`not valid JSON: ${ctx.show(nativeManifest)}`);
  if (manifest.name !== HOST_NAME) return broken(`wrong name in ${ctx.show(nativeManifest)}`);
  if (!Array.isArray(manifest.allowed_extensions) || !manifest.allowed_extensions.includes(EXTENSION_ID)) {
    return broken(`${ctx.show(nativeManifest)} does not allow the Claudezilla add-on`);
  }
  if (typeof manifest.path !== 'string') return broken(`no path in ${ctx.show(nativeManifest)}`);

  const wrapperText = readText(manifest.path);
  if (wrapperText === null) return broken(`it points to a missing file: ${ctx.show(manifest.path)}`);
  if (!ctx.windows) {
    try {
      accessSync(manifest.path, constants.X_OK);
    } catch {
      return broken(`not executable: ${ctx.show(manifest.path)}`);
    }
  }
  const wrapper = parseWrapper(wrapperText);
  // Very old installs pointed straight at host/index.js.
  const host = wrapper?.host ?? join(dirname(manifest.path), 'index.js');
  const root = dirname(dirname(host));
  if (!statSync(host, { throwIfNoEntry: false })?.isFile()) return broken(`the host is missing: ${ctx.show(host)}`, root);
  if (wrapper && !pathExists(wrapper.node)) {
    notes.push(`Node.js is no longer at ${ctx.show(wrapper.node)}. The host looks for another one. Run setup again to fix the path.`);
  }

  if (ctx.windows) {
    const value = /REG_SZ\s+(.*?)\s*$/m.exec(reg(ctx, ['query', REGISTRY_KEY, '/ve']).stdout)?.[1];
    // reg.exe prints in the console code page, so only the ASCII part of a path compares.
    const comparable = (path) => path?.toLowerCase().replace(/[^\x20-\x7e]+/g, '?');
    if (comparable(value) !== comparable(nativeManifest)) {
      return broken('the registry key for Firefox is missing or points somewhere else', root);
    }
  }
  return { problem: null, root, notes };
}

// ---------------------------------------------------------------------------
// Old clones
// ---------------------------------------------------------------------------

/** Remember that something pointed into a clone, so setup can say it is unused now. */
export function rememberClone(ctx, root, currentRoot) {
  if (!root || !isCheckout(root)) return;
  if (pathExists(currentRoot) && realpathSync(root) === realpathSync(currentRoot)) return;
  ctx.clones.add(root);
}

/** Is this one of our skill links? Dangling links count: their clone is gone. */
export function isOurSkillLink(path, target) {
  return isLink(path) && /[\\/]plugin[\\/]skills[\\/]claudezilla-browser[\\/]?$/.test(target);
}
