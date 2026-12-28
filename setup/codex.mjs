/**
 * OpenAI Codex: the CLI, IDE extension and desktop app share $CODEX_HOME/config.toml.
 *
 * Setup only reads that file. Changes go through `codex mcp add`, which replaces
 * an entry as a whole and knows only command, arguments and environment. An
 * entry with other settings is therefore left alone.
 */

import { isAbsolute, join } from 'node:path';
import { findOnPath } from './commands.mjs';
import { pathExists, readText } from './files.mjs';
import { rememberClone } from './helper.mjs';
import { SERVER, entryRoot, entryServer, reportReplaced, serverInText, socketEnv, updateEntry, warnRemote } from './servers.mjs';

export const codexConfigFile = (ctx) => join(ctx.paths.codexDir, 'config.toml');

/**
 * Find the claudezilla entry in config.toml.
 *
 * @returns {{text: string, extras: string[]}|null} `extras`: settings that
 *   `codex mcp add` would drop
 */
export function readCodexEntry(toml) {
  const extras = new Set();
  const lines = [];
  let table = null;
  for (const line of toml.split(/\r?\n/)) {
    const header = /^\s*\[+([^\]]*)\]+\s*(#.*)?$/.exec(line);
    if (header) {
      const [first, name, sub] = header[1].split('.').map((part) => part.trim().replace(/^["']|["']$/g, ''));
      table = first === 'mcp_servers' && name === SERVER ? sub ?? '' : null;
      if (table === null) continue;
      lines.push(line);
      if (table !== '' && table !== 'env') extras.add(table);
      continue;
    }
    if (table === null) {
      // Written as an inline table or dotted keys: valid, but not something to take apart here.
      if (/^\s*(mcp_servers\s*[.=].*)?["']?claudezilla["']?\s*[.=]/.test(line)) {
        lines.push(line);
        extras.add('its layout');
      }
      continue;
    }
    lines.push(line);
    const key = /^\s*(?:([\w-]+)|"([^"]*)"|'([^']*)')\s*[.=]/.exec(line);
    const name = key && (key[1] ?? key[2] ?? key[3]);
    if (table === '' && name && !['command', 'args', 'env'].includes(name) && !/^\s*enabled\s*=\s*true\b/.test(line)) {
      extras.add(name);
    }
  }
  return lines.length > 0 ? { text: lines.join('\n'), extras: [...extras] } : null;
}

/** JSON strings and arrays of strings are valid TOML. */
function tomlSettings({ command, args, env }) {
  const variables = Object.entries(env ?? {}).map(([name, value]) => `${JSON.stringify(name)} = ${JSON.stringify(value)}`);
  return [
    `command = ${JSON.stringify(command)}`,
    `args = ${JSON.stringify(args)}`,
    ...(variables.length > 0 ? [`env = { ${variables.join(', ')} }`] : []),
  ].join('\n');
}

/** The entry as Codex reads it. */
function getEntry(ctx, codex) {
  const result = ctx.run(codex, ['mcp', 'get', SERVER, '--json'], { cwd: ctx.home, env: ctx.env });
  if (!result.ok) return null;
  try {
    return JSON.parse(result.stdout).transport ?? null;
  } catch {
    return null;
  }
}

export function registerCodex(ctx, { root, node, server }) {
  const file = codexConfigFile(ctx);
  const current = readCodexEntry(readText(file) ?? '');
  const codex = findOnPath(ctx, 'codex');
  const forwarded = socketEnv(ctx);
  const defaults = { command: node, args: [server], env: forwarded };

  if (!codex) {
    if (current && serverInText(current.text) !== null && current.text.includes(JSON.stringify(server))) {
      return ctx.ok(`MCP server registered in ${ctx.show(file)}.`);
    }
    ctx.fail(current
      ? `The codex command was not found. In ${ctx.show(file)}, change the claudezilla entry to these values, and keep your own settings:`
      : `The codex command was not found. Add this to ${ctx.show(file)}:`);
    return ctx.print(`\n${current ? '' : `[mcp_servers.${SERVER}]\n`}${tomlSettings(defaults)}\n`);
  }

  let entry = defaults;
  let old;
  let replaced = null;
  if (current) {
    const transport = getEntry(ctx, codex);
    if (!transport) return ctx.fail(`Codex could not read its claudezilla entry in ${ctx.show(file)}. It was left as it is. Fix it, then run setup again.`);
    if (transport.type !== 'stdio') return warnRemote(ctx, file);
    old = { command: transport.command, args: transport.args ?? [], env: transport.env ?? {} };
    if (transport.cwd) old.cwd = transport.cwd;

    const reachesSocket = Object.keys(forwarded).every((name) => name in old.env
      || (transport.env_vars ?? []).some((variable) => (variable.name ?? variable) === name));
    const startable = !isAbsolute(old.command) || pathExists(old.command);
    if (entryServer(old) === server && startable && reachesSocket) return ctx.ok('MCP server already registered.');

    ({ entry, replaced } = updateEntry(old, defaults, node));
    entry = { ...entry, env: { ...forwarded, ...old.env } };
    if (current.extras.length > 0) {
      ctx.fail(`Codex would drop settings from your claudezilla entry (${current.extras.join(', ')}), so it was left as it is. In ${ctx.show(file)}, set these values yourself:`);
      return ctx.print(`\n${tomlSettings(entry)}\n`);
    }
  }

  const env = Object.entries(entry.env).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
  const added = ctx.run(codex, ['mcp', 'add', SERVER, ...env, '--', entry.command, ...entry.args], { cwd: ctx.home, env: ctx.env });
  if (!added.ok) {
    ctx.fail(`"codex mcp add" failed: ${added.message}`);
    if (old) ctx.note('Your earlier registration was kept. Run setup again to update it.');
    return;
  }
  rememberClone(ctx, entryRoot(old), root);
  reportReplaced(ctx, replaced);
  ctx.ok(`MCP server registered in ${ctx.show(file)}.`);
}

export function codexRegistration(ctx, server) {
  const file = codexConfigFile(ctx);
  const entry = readCodexEntry(readText(file) ?? '');
  if (!entry) return { file, registered: false, server: null };
  const path = entry.text.includes(JSON.stringify(server)) ? server : serverInText(entry.text);
  return { file, registered: true, server: path };
}

export function unregisterCodex(ctx) {
  const file = codexConfigFile(ctx);
  if (!readCodexEntry(readText(file) ?? '')) return 'absent';
  const codex = findOnPath(ctx, 'codex');
  if (!codex) throw new Error(`the codex command was not found. Remove [mcp_servers.${SERVER}] by hand`);
  const removed = ctx.run(codex, ['mcp', 'remove', SERVER], { cwd: ctx.home, env: ctx.env });
  if (!removed.ok) throw new Error(`"codex mcp remove" failed: ${removed.message}`);
  return 'removed';
}
