/** The claudezilla command: setup, status, uninstall. */

import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { isOlderVersion } from '../mcp/helper-version.js';
import {
  AGENTS, AGENT_NAMES, detectAgents, findCloneUsers, readRegistrations, registerAgent, rememberPluginClone, unregisterAgents,
} from './agents.mjs';
import { findNode } from './commands.mjs';
import { ADDON_URL, SETUP_COMMAND } from './context.mjs';
import { pathExists } from './files.mjs';
import {
  helperVersion, inspectHost, installHelper, isCheckout, registerHost, registeredRoot, rememberClone, removeHelper,
  serverScript, unregisterHost, wrapperPath, writeWrapper,
} from './helper.mjs';
import { sameFile } from './servers.mjs';

const USAGE = `Claudezilla: let your coding agent use Firefox.

Install or update:
  ${SETUP_COMMAND}

Commands:
  setup       Install or update the helper and connect your agents
  status      Check the installation. Changes nothing
  uninstall   Remove the helper and every claudezilla registration

Options for setup and status:
  --target NAME    Only this agent: ${AGENTS.join(', ')}
                   or all. Default: every agent found on this computer
  --profile NAME   Only this OMP profile

Options for setup:
  --dev            Use this source checkout in place (for contributors)

Options for status:
  --strict         Exit with code 1 when something is missing
`;

const target = { type: 'string', short: 't' };
const profile = { type: 'string', short: 'P' };
const COMMANDS = {
  setup: { run: setup, options: { target, profile, dev: { type: 'boolean' } } },
  status: { run: status, options: { target, profile, strict: { type: 'boolean' } } },
  uninstall: { run: uninstall, options: {} },
};

/** @returns {number} exit code */
export function main(argv, ctx) {
  const [name, ...rest] = argv;
  if (name === undefined || ['help', '--help', '-h'].includes(name)) {
    ctx.print(USAGE);
    return 0;
  }
  if (name === '--version' || name === '-v') {
    ctx.print(helperVersion(ctx.packageRoot));
    return 0;
  }
  if (!Object.hasOwn(COMMANDS, name)) {
    ctx.print(`Unknown command: ${name}\n\n${USAGE}`);
    return 2;
  }

  const command = COMMANDS[name];
  let options;
  try {
    options = parseArgs({ args: rest, options: { ...command.options, help: { type: 'boolean', short: 'h' } } }).values;
    checkOptions(options);
  } catch (error) {
    ctx.print(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    ctx.print(USAGE);
    return 0;
  }
  return command.run(ctx, options);
}

function checkOptions({ target: agent, profile: name }) {
  if (agent !== undefined && agent !== 'all' && !AGENTS.includes(agent)) {
    throw new Error(`Unknown target: ${agent}. Choose from: ${AGENTS.join(', ')}, all.`);
  }
  if (name !== undefined && (!name || /[\\/]|^\.\.?$/.test(name))) throw new Error(`Not a profile name: "${name}".`);
}

function chosenAgents(ctx, agent) {
  if (agent === undefined) return detectAgents(ctx);
  return agent === 'all' ? AGENTS : [agent];
}

// ---------------------------------------------------------------------------
// setup
// ---------------------------------------------------------------------------

function setup(ctx, options) {
  const version = helperVersion(ctx.packageRoot);
  ctx.print(`Claudezilla ${version} setup\n`);

  const problem = checkSource(ctx, options.dev);
  if (problem) {
    ctx.warn(problem);
    return 1;
  }
  const node = findNode(ctx);
  if (!node) {
    ctx.warn('Node.js 18.17 or newer was not found. Install it from https://nodejs.org, then run setup again.');
    return 1;
  }

  const root = options.dev ? ctx.packageRoot : ctx.paths.helper;
  let firstMove = false;
  ctx.print('Helper');
  try {
    rememberClone(ctx, registeredRoot(ctx), root);
    if (options.dev) {
      writeWrapper(ctx, wrapperPath(ctx, root), node, root);
      ctx.ok(`Using this checkout: ${ctx.show(root)}`);
    } else {
      const before = installHelper(ctx, node);
      firstMove = before === null;
      ctx.ok(`${helperChange(before, version)} in ${ctx.show(root)}`);
    }
    registerHost(ctx, wrapperPath(ctx, root));
    ctx.ok(`Registered with Firefox: ${ctx.show(ctx.paths.nativeManifest)}`);
  } catch (error) {
    ctx.warn(`The helper could not be installed: ${error.message}`);
    ctx.note(['EPERM', 'EACCES', 'EBUSY'].includes(error.code)
      ? 'Check that you may write to that folder. Close Firefox and your agents, then run setup again.'
      : 'Fix the problem, then run setup again.');
    return 1;
  }

  const agents = chosenAgents(ctx, options.target);
  const unfinished = [];
  const manual = [];
  for (const agent of agents) {
    ctx.failed = false;
    const result = registerAgent(ctx, agent, { root, node, profile: options.profile, firstMove });
    if (ctx.failed) unfinished.push(AGENT_NAMES[agent]);
    else if (result === 'manual') manual.push(AGENT_NAMES[agent]);
  }

  reportClones(ctx, root);
  ctx.print(unfinished.length > 0
    ? `\nThe helper is installed, but these agents are not fully connected: ${unfinished.join(', ')}.`
    : '\nDone.');
  ctx.print('\nWhat to do next:');
  const steps = [
    ...(unfinished.length > 0 ? [`Follow the warnings above for ${unfinished.join(', ')}. Then run setup again: ${SETUP_COMMAND}`] : []),
    ...(manual.length > 0 ? [`Add the settings printed above for ${manual.join(', ')}.`] : []),
    `Install the Firefox add-on if you do not have it yet: ${ADDON_URL}`,
    'Restart Firefox.',
    agents.length > 0
      ? 'Restart your agent sessions.'
      : `No coding agent was found. Install one, then run: ${SETUP_COMMAND}`,
  ];
  steps.forEach((step, index) => ctx.print(`  ${index + 1}. ${step}`));
  return 0;
}

/** Why this package cannot be set up from where it is, or null. */
function checkSource(ctx, dev) {
  const root = ctx.packageRoot;
  if (dev) {
    if (!isCheckout(root)) return `--dev only works in a source checkout. Run: ${SETUP_COMMAND}`;
    return pathExists(join(root, 'mcp', 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'))
      ? null
      : `The MCP server's dependencies are missing. Run this first: cd "${join(root, 'mcp')}" && npm ci --ignore-scripts`;
  }
  if (isCheckout(root)) return `This is a source checkout. To install Claudezilla, run: ${SETUP_COMMAND}\n         To use this checkout itself, add --dev.`;
  return pathExists(join(root, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'))
    ? null
    : `This copy of the package is incomplete. Run: ${SETUP_COMMAND}`;
}

function helperChange(before, version) {
  if (before === null) return `Installed ${version}`;
  return before === version ? `Reinstalled ${version}` : `Updated from ${before} to ${version}`;
}

function reportClones(ctx, root) {
  try {
    rememberPluginClone(ctx, root);
  } catch (error) {
    ctx.warn(`Could not check the Claude Code plugins: ${error.message}`);
  }
  if (ctx.clones.size === 0) return;
  ctx.print('\nEarlier install');
  for (const clone of ctx.clones) {
    const { users, unreadable } = findCloneUsers(ctx, clone);
    const list = (files) => files.map(ctx.show).join(', ');
    if (users.length > 0) {
      ctx.warn(`${ctx.show(clone)} is still used by ${list(users)}. Keep the folder, or change that first.`);
    } else {
      ctx.note(`The helper replaces ${ctx.show(clone)}. Setup found nothing else that uses it, and did not change it.`);
    }
    if (unreadable.length > 0) ctx.warn(`Setup could not read ${list(unreadable)}. Check there too before you delete the folder.`);
  }
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

function status(ctx, options) {
  let missing = 0;
  const miss = (text) => {
    missing++;
    ctx.warn(text);
  };
  ctx.print('Claudezilla status (changes nothing)\n\nHelper');

  const host = readHost(ctx);
  if (host.problem) miss(`Firefox registration: ${host.problem}`);
  else ctx.ok(`Firefox registration: ${ctx.show(ctx.paths.nativeManifest)}`);
  host.notes.forEach(ctx.note);

  const root = host.root ?? ctx.paths.helper;
  const installed = helperVersion(root);
  if (installed) {
    const latest = helperVersion(ctx.packageRoot);
    ctx.ok(`Helper ${installed} in ${ctx.show(root)}`);
    if (isOlderVersion(installed, latest)) ctx.note(`Version ${latest} is available. To update, run: ${SETUP_COMMAND}`);
  } else {
    miss('Helper not found.');
  }

  for (const agent of chosenAgents(ctx, options.target)) {
    ctx.print(`\n${AGENT_NAMES[agent]}`);
    const server = serverScript(root);
    let registrations;
    try {
      registrations = readRegistrations(ctx, agent, { server, profile: options.profile });
    } catch (error) {
      miss(`Could not read the settings: ${error.message}`);
      continue;
    }
    if (registrations.length === 0) miss(`Profile "${options.profile}" not found.`);
    for (const found of registrations) {
      const name = ctx.show(found.file);
      if (found.invalid) miss(`Not valid JSON: ${name}`);
      else if (!found.registered) {
        // Setup cannot register here itself, so only a direct question counts.
        if (found.manual && options.target !== agent) ctx.note(`Not set up in ${name}`);
        else miss(`Not registered in ${name}`);
      } else if (found.server && !sameFile(found.server, server)) {
        miss(`Registered in ${name}, but not for this helper: ${ctx.show(found.server)}`);
      } else if (found.command && isAbsolute(found.command) && !pathExists(found.command)) {
        miss(`Registered in ${name}, but its command is gone: ${ctx.show(found.command)}`);
      } else if (found.problem) miss(`Registered in ${name}, but not connected: ${found.problem}`);
      else ctx.ok(`Registered in ${name}`);
      if (found.note) ctx.note(found.note);
    }
  }

  ctx.print(missing === 0 ? '\nEverything is in place.' : `\n${missing} to fix. Read the warnings above, then run: ${SETUP_COMMAND}`);
  return options.strict && missing > 0 ? 1 : 0;
}

function readHost(ctx) {
  try {
    return inspectHost(ctx);
  } catch (error) {
    return { problem: error.message, root: null, notes: [] };
  }
}

// ---------------------------------------------------------------------------
// uninstall
// ---------------------------------------------------------------------------

function uninstall(ctx) {
  ctx.print('Removing Claudezilla\n');
  let clean = unregisterAgents(ctx);
  const attempt = (what, action) => {
    try {
      if (action()) ctx.ok(`Removed ${what}.`);
    } catch (error) {
      clean = false;
      ctx.warn(`Could not remove ${what}: ${error.message}`);
    }
  };
  attempt('the Firefox registration', () => unregisterHost(ctx));
  attempt(ctx.show(ctx.paths.helper), () => removeHelper(ctx));

  ctx.print(clean
    ? '\nDone. What to do next:'
    : '\nSome parts are left, see above. Close Firefox and your agents, then run uninstall again. After that:');
  ctx.print('  1. Remove the add-on in Firefox: Add-ons and themes > Extensions > Claudezilla > Remove.');
  ctx.print('  2. Restart Firefox and your agent sessions.');
  return clean ? 0 : 1;
}
