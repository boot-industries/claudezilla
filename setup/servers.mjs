/** The claudezilla MCP server entry: adapting it, and storing it for an agent. */

import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { withSignalsHeld } from './commands.mjs';
import { isObject, pathExists, readJson, writeJson } from './files.mjs';
import { rememberClone } from './helper.mjs';

export const SERVER = 'claudezilla';

/** For agents that may not show MCP images: screenshots are also written to disk. */
export const SCREENSHOT_ENV = { CLAUDEZILLA_SCREENSHOT_FILES: '1' };

/**
 * On Linux the host puts its socket in XDG_RUNTIME_DIR. Agents that start MCP
 * servers with a reduced environment leave that out, and the server would look
 * in the wrong folder. The variables needed on Windows are passed on by all.
 */
export function socketEnv(ctx) {
  const dir = ctx.env.XDG_RUNTIME_DIR;
  return ctx.platform === 'linux' && dir ? { XDG_RUNTIME_DIR: dir } : {};
}

export const notJson = (ctx, file) => `${ctx.show(file)} is not valid JSON. It was left as it is. Fix it, then run setup again.`;

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

const serverIndex = (args) => args.findIndex((arg) => typeof arg === 'string' && /(^|[\\/])server\.js$/.test(arg));

/** The server.js an entry starts, or null. */
export function entryServer(entry) {
  if (!isObject(entry) || !Array.isArray(entry.args)) return null;
  const index = serverIndex(entry.args);
  if (index === -1) return null;
  return typeof entry.cwd === 'string' ? resolve(entry.cwd, entry.args[index]) : entry.args[index];
}

/** Folder that holds mcp/server.js. The old Windows installer wrote forward slashes. */
export function entryRoot(entry) {
  const server = entryServer(entry);
  return server && isAbsolute(server) ? dirname(dirname(resolve(server))) : null;
}

export function sameFile(a, b) {
  const real = (path) => (pathExists(path) ? realpathSync(path) : resolve(path));
  return real(a) === real(b);
}

/** An entry that reaches a server by address was made by the user for a purpose of their own. */
export function isRemote(entry) {
  return isObject(entry) && typeof entry.command !== 'string'
    && ['url', 'serverUrl', 'httpUrl'].some((key) => typeof entry[key] === 'string');
}

export function warnRemote(ctx, file) {
  ctx.warn(`${ctx.show(file)} connects claudezilla through a web address. It was left as it is. To use the helper instead, remove that entry and run setup again.`);
}

/**
 * Point an existing entry at a new server. Environment, timeout, other
 * arguments and unknown settings stay as the user left them.
 *
 * @returns {{entry: object, replaced: string|null}} `replaced`: the old command
 *   line when it could not be adapted and was dropped
 */
export function updateEntry(old, defaults, node) {
  if (!isObject(old) || typeof old.command !== 'string') return { entry: defaults, replaced: null };

  const args = Array.isArray(old.args) ? [...old.args] : [];
  const index = serverIndex(args);
  if (index === -1) {
    return {
      entry: { ...defaults, ...old, command: defaults.command, args: defaults.args },
      replaced: [old.command, ...args].join(' '),
    };
  }

  const entry = { ...old, args };
  const oldRoot = entryRoot(old);
  const current = args[index] === defaults.args[0];
  args[index] = defaults.args[0];
  // A launcher such as `env` or `volta run` stays. An absolute Node path means the
  // agent may have no Node on its PATH, so it stays absolute.
  if (/^node(\.exe)?$/i.test(old.command.split(/[\\/]/).pop())) {
    if (!isAbsolute(old.command)) entry.command = defaults.command;
    else if (!current || !pathExists(old.command)) entry.command = node;
  }
  // A working folder inside the old clone would keep the clone needed.
  if (typeof old.cwd === 'string' && oldRoot && (resolve(old.cwd) + sep).startsWith(oldRoot + sep)) delete entry.cwd;
  return { entry, replaced: null };
}

export function reportReplaced(ctx, replaced) {
  if (replaced) ctx.note(`Replaced a start command that setup does not know: ${replaced}`);
}

// ---------------------------------------------------------------------------
// Agents with a JSON file
// ---------------------------------------------------------------------------

/**
 * Register in a JSON config file.
 * @returns {boolean} true when the file now starts this server
 */
export function registerInFile(ctx, file, defaults, { root, node }) {
  const config = readJson(file);
  if (!config) {
    ctx.fail(notJson(ctx, file));
    return false;
  }
  const servers = config.data.mcpServers ?? {};
  if (!isObject(servers)) {
    ctx.fail(`${ctx.show(file)} has an unexpected "mcpServers" setting. It was left as it is.`);
    return false;
  }
  const old = servers[SERVER];
  if (isRemote(old)) {
    warnRemote(ctx, file);
    return false;
  }
  const { entry, replaced } = updateEntry(old, defaults, node);
  if (!isDeepStrictEqual(old, entry)) {
    config.data.mcpServers = { ...servers, [SERVER]: entry };
    writeJson(file, config.data, config.text);
    rememberClone(ctx, entryRoot(old), root);
    reportReplaced(ctx, replaced);
  }
  ctx.ok(`MCP server registered in ${ctx.show(file)}.`);
  return true;
}

/** Remove the claudezilla entry from one JSON config file. */
export function removeFromFile(file, dropEmpty = false) {
  const config = readJson(file);
  if (!config) return 'invalid';
  const servers = config.data.mcpServers;
  if (!isObject(servers) || !(SERVER in servers)) return 'absent';
  delete servers[SERVER];
  if (dropEmpty && Object.keys(servers).length === 0) delete config.data.mcpServers;
  writeJson(file, config.data, config.text);
  return 'removed';
}

// ---------------------------------------------------------------------------
// Agents with a command that takes a JSON entry (Claude Code, Mercury CLI)
// ---------------------------------------------------------------------------

function storeEntry(file, entry) {
  const config = readJson(file);
  if (!config) throw new Error(`could not write the claudezilla entry to ${file}: the file is not valid JSON`);
  config.data.mcpServers = { ...config.data.mcpServers, [SERVER]: entry };
  writeJson(file, config.data, config.text);
}

/**
 * Register for the user with `<name> mcp <addVerb>`.
 *
 * @param {object} agent
 * @param {string} agent.name - Command name, for messages
 * @param {string|null} agent.program - Path of the command
 * @param {string} agent.file - Config file the command writes
 * @param {string} agent.addVerb - Subcommand that takes a name and a JSON entry
 */
export function registerWithCommand(ctx, { name, program, file, addVerb }, defaults, { root, node }) {
  const config = readJson(file);
  if (!config) return ctx.fail(notJson(ctx, file));

  const old = config.data.mcpServers?.[SERVER];
  if (isRemote(old)) return warnRemote(ctx, file);
  const { entry, replaced } = updateEntry(old, defaults, node);
  if (isDeepStrictEqual(old, entry)) return ctx.ok('MCP server already registered.');
  if (!program) {
    return ctx.fail(`MCP server not registered: the ${name} command was not found. Install it, then run setup again.`);
  }

  // The command refuses to overwrite, so the old entry has to go first.
  const failure = withSignalsHeld(() => {
    const mcp = (...args) => ctx.run(program, ['mcp', ...args], { cwd: ctx.home, env: ctx.env });
    if (old !== undefined) {
      const removed = mcp('remove', '--scope', 'user', SERVER);
      if (!removed.ok) return `"${name} mcp remove" failed: ${removed.message}`;
    }
    const added = mcp(addVerb, '--scope', 'user', SERVER, JSON.stringify(entry));
    if (!added.ok) {
      if (old !== undefined) storeEntry(file, old);
      return `"${name} mcp ${addVerb}" failed: ${added.message}`;
    }
    // The command may drop settings that it does not know. They are the user's: put them back.
    if (old !== undefined) {
      const stored = readJson(file)?.data.mcpServers?.[SERVER] ?? {};
      if (Object.keys(entry).some((key) => !isDeepStrictEqual(stored[key], entry[key]))) {
        storeEntry(file, { ...stored, ...entry });
      }
    }
    return null;
  });

  if (failure) {
    ctx.fail(failure);
    if (old !== undefined) ctx.note('Your earlier registration was kept. Run setup again to update it.');
    else ctx.note(`Run this yourself: ${name} mcp add --scope user ${SERVER} -- node "${defaults.args[0]}"`);
    return;
  }
  rememberClone(ctx, entryRoot(old), root);
  reportReplaced(ctx, replaced);
  ctx.ok('MCP server registered for all projects.');
}

/** Remove the user entry with the agent's command, or from its file when that does not work. */
export function unregisterWithCommand(ctx, { program, file }) {
  const servers = readJson(file)?.data.mcpServers;
  const present = isObject(servers) && SERVER in servers;
  if (present && program) ctx.run(program, ['mcp', 'remove', '--scope', 'user', SERVER], { cwd: ctx.home, env: ctx.env });
  const result = removeFromFile(file);
  return present && result === 'absent' ? 'removed' : result;
}

// ---------------------------------------------------------------------------
// Config files that are only read
// ---------------------------------------------------------------------------

/** Every way a config file may spell a path. */
function spellings(path) {
  return [path, JSON.stringify(path).slice(1, -1), path.replace(/\\/g, '/')];
}

export function mentionsServer(text, server) {
  return spellings(server).some((spelling) => text.includes(spelling));
}

/** Does a text name this folder or anything in it, however the path is written or escaped? */
export function mentionsFolder(ctx, text, folder) {
  const slashes = (path) => path.replace(/\\+/g, '/');
  const plainText = slashes(text);
  const roots = new Set([folder, realpathSync(folder)]);
  if (folder.startsWith(ctx.home + sep)) {
    const rest = folder.slice(ctx.home.length);
    for (const home of ['~', '$HOME', '${HOME}', '%USERPROFILE%']) roots.add(home + rest);
  }
  return [...roots].some((path) => {
    const literal = slashes(path).replace(/[.*+?^${}()|[\]]/g, '\\$&');
    return new RegExp(`${literal}(?![\\w.-])`, ctx.windows ? 'i' : '').test(plainText);
  });
}

/** The server.js named in a YAML or TOML text, for messages. */
export function serverInText(text) {
  return /(?:~|\/|[A-Za-z]:[\\/])[^"'\n]*server\.js/.exec(text)?.[0] ?? null;
}

/** What a hand-edited YAML config says about claudezilla. */
export function readYamlRegistration(text, server) {
  if (!/^\s*["']?claudezilla["']?\s*:/m.test(text)) return { registered: false, server: null };
  return { registered: true, server: mentionsServer(text, server) ? server : serverInText(text) ?? 'unknown path' };
}

/** Show a config block that the user has to add. */
export function showBlock(ctx, file, text, block) {
  if (/^\s*["']?claudezilla["']?\s*:/m.test(text)) {
    ctx.warn(`${ctx.show(file)} has an older claudezilla entry. Change its command and args to these, and keep your own settings:`);
  } else {
    ctx.note(`Add this to ${ctx.show(file)}:`);
  }
  ctx.print(`\n${block}\n`);
}
