/**
 * Two unrelated programs are called `mercury`:
 *
 * - Mercury Agent (mercuryagent.sh) keeps its servers in ~/.mercury/mercury.yaml.
 *   `mercury mcp add` can create an entry, but nothing can show an existing one
 *   in full: `mcp list` masks values. An existing entry is left to the user.
 * - Mercury CLI (mercury-cli.ai) keeps them in a JSON file and takes JSON entries.
 */

import { join } from 'node:path';
import { findOnPath } from './commands.mjs';
import { isDirectory, pathExists, readJson, readText } from './files.mjs';
import {
  SCREENSHOT_ENV, SERVER, mentionsServer, readYamlRegistration, registerWithCommand, showBlock, socketEnv,
  unregisterWithCommand,
} from './servers.mjs';

export const mercuryAgentFile = (ctx) => join(ctx.paths.mercuryDir, 'mercury.yaml');

export function mercuryCliFile(ctx) {
  const legacy = join(ctx.paths.mercuryCliDir, '.config.json');
  return pathExists(legacy) ? legacy : join(ctx.paths.mercuryCliDir, '.mercury.json');
}

/** Which of the two is installed, and which one the `mercury` command belongs to. */
function findMercury(ctx) {
  const program = findOnPath(ctx, 'mercury');
  const help = program ? ctx.run(program, ['mcp', '--help'], { cwd: ctx.home, env: ctx.env }).stdout : '';
  const cli = /^\s*import\b/m.test(help) ? program : null;
  const agent = !cli && /^\s*allow\b/m.test(help) ? program : null;
  const hasCli = cli !== null || isDirectory(ctx.paths.mercuryCliDir);
  return { cli, agent, hasCli, hasAgent: agent !== null || isDirectory(ctx.paths.mercuryDir) || !hasCli };
}

const cliAgent = (ctx, program) => ({ name: 'mercury', program, file: mercuryCliFile(ctx), addVerb: 'import' });

/** @returns {'manual'|undefined} 'manual' when the user has to add a block */
export function registerMercury(ctx, { root, node, server }) {
  const mercury = findMercury(ctx);
  if (mercury.hasCli) {
    registerWithCommand(ctx, cliAgent(ctx, mercury.cli), { type: 'stdio', command: 'node', args: [server], env: SCREENSHOT_ENV }, { root, node });
  }
  return mercury.hasAgent ? registerMercuryAgent(ctx, mercury.agent, node, server) : undefined;
}

function registerMercuryAgent(ctx, program, node, server) {
  const file = mercuryAgentFile(ctx);
  const text = readText(file) ?? '';
  if (mentionsServer(text, server)) return void ctx.ok(`MCP server registered in ${ctx.show(file)}.`);

  const env = { ...SCREENSHOT_ENV, ...socketEnv(ctx) };
  if (program && !readYamlRegistration(text, server).registered) {
    const added = ctx.run(program, [
      'mcp', 'add', SERVER, '--stdio', node, ...Object.entries(env).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
      '--allow', '*', '--yes', '--', server,
    ], { cwd: ctx.home, env: ctx.env });
    if (added.ok) return void ctx.ok(`MCP server registered in ${ctx.show(file)}. All Claudezilla tools are allowed there; Mercury's own approval settings decide when it asks.`);
    ctx.fail(`"mercury mcp add" failed: ${added.message}`);
  }
  showBlock(ctx, file, text, `mcp:
  servers:
    claudezilla:
      transport: stdio
      command: ${JSON.stringify(node)}
      args: ${JSON.stringify([server])}
      env:
${Object.entries(env).map(([name, value]) => `        ${name}: ${JSON.stringify(value)}`).join('\n')}
      tools:
        allow: ["*"]`);
  return 'manual';
}

export function mercuryRegistrations(ctx, server, readFileRegistration) {
  const { agent, hasCli, hasAgent } = findMercury(ctx);
  const found = [];
  if (hasCli) found.push(readFileRegistration(mercuryCliFile(ctx)));
  if (hasAgent) {
    const file = mercuryAgentFile(ctx);
    found.push({ file, manual: agent === null, ...readYamlRegistration(readText(file) ?? '', server) });
  }
  return found;
}

export function unregisterMercuryCli(ctx) {
  const file = mercuryCliFile(ctx);
  if (!readJson(file)?.data.mcpServers?.[SERVER]) return pathExists(file) && !readJson(file) ? 'invalid' : 'absent';
  return unregisterWithCommand(ctx, cliAgent(ctx, findMercury(ctx).cli));
}

export function unregisterMercuryAgent(ctx) {
  const file = mercuryAgentFile(ctx);
  if (!readYamlRegistration(readText(file) ?? '', '').registered) return 'absent';
  const { agent } = findMercury(ctx);
  if (!agent) throw new Error('remove its claudezilla entry by hand');
  const removed = ctx.run(agent, ['mcp', 'remove', SERVER], { cwd: ctx.home, env: ctx.env });
  if (!removed.ok) throw new Error(`"mercury mcp remove" failed: ${removed.message}`);
  return 'removed';
}
