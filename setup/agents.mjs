/** Connecting coding agents: which exist, and what setup, status and uninstall do for each. */

import { mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { codexConfigFile, codexRegistration, registerCodex, unregisterCodex } from './codex.mjs';
import { findOnPath } from './commands.mjs';
import { isDirectory, isLink, isObject, pathExists, readJson, readText, writeJson } from './files.mjs';
import { isOurSkillLink, rememberClone, serverScript, skillFolder } from './helper.mjs';
import {
  mercuryAgentFile, mercuryCliFile, mercuryRegistrations, registerMercury, unregisterMercuryAgent, unregisterMercuryCli,
} from './mercury.mjs';
import {
  SCREENSHOT_ENV, SERVER, entryRoot, entryServer, mentionsFolder, mentionsServer, notJson, readYamlRegistration,
  registerInFile, registerWithCommand, removeFromFile, showBlock, socketEnv, unregisterWithCommand, updateEntry,
} from './servers.mjs';

export const AGENT_NAMES = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  omp: 'Oh My Pi (OMP)',
  pi: 'Pi',
  mercury: 'Mercury',
  hermes: 'Hermes Agent',
};
export const AGENTS = Object.keys(AGENT_NAMES);

const SKILL = 'claudezilla-browser';

/** Written by older releases. Both let an agent act without asking first. */
const ALL_TOOLS = 'mcp__claudezilla__*';
const ATTACH_TAB = 'mcp__claudezilla__firefox_attach_tab';
const EVALUATE = 'mcp__claudezilla__firefox_evaluate';

/** Agents that are installed here, judged by their config folder or program. */
export function detectAgents(ctx) {
  const { paths } = ctx;
  const folders = {
    claude: [paths.claudeDir],
    codex: [paths.codexDir],
    // ~/.gemini alone belongs to Gemini CLI.
    antigravity: ['config', 'antigravity', 'antigravity-ide'].map((name) => join(paths.geminiDir, name)),
    omp: [paths.ompDir],
    pi: [paths.piDir],
    mercury: [paths.mercuryDir, paths.mercuryCliDir],
    hermes: [paths.hermesDir],
  };
  const programs = { antigravity: 'agy' };
  return AGENTS.filter((agent) => folders[agent].some(isDirectory)
    || (agent === 'claude' ? findClaude(ctx) : findOnPath(ctx, programs[agent] ?? agent)) !== null);
}

/**
 * Connect one agent. Problems are reported with ctx.fail.
 *
 * @param {object} options
 * @param {string} options.root - Installed helper, or the checkout with --dev
 * @param {string} options.node
 * @param {string} [options.profile] - OMP profile
 * @param {boolean} options.firstMove - No helper was installed before this run
 * @returns {'manual'|undefined} 'manual' when the user has to add a printed block
 */
export function registerAgent(ctx, agent, options) {
  ctx.print(`\n${AGENT_NAMES[agent]}`);
  const register = { claude: registerClaude, codex: registerCodex, antigravity: registerAntigravity, omp: registerOmp, pi: registerPi, mercury: registerMercury, hermes: registerHermes }[agent];
  let result;
  step(ctx, 'Could not register the MCP server', () => { result = register(ctx, { ...options, server: serverScript(options.root) }); });

  const skills = {
    claude: ctx.paths.claudeSkills,
    antigravity: join(ctx.paths.geminiDir, 'config', 'skills'),
  }[agent] ?? ctx.paths.agentSkills;
  step(ctx, 'Could not link the skill', () => {
    linkSkill(ctx, skills, options.root);
    // Mercury Agent has its own skill folder; Mercury CLI reads the shared one.
    if (agent === 'mercury' && isDirectory(ctx.paths.mercuryDir)) linkSkill(ctx, join(ctx.paths.mercuryDir, 'skills'), options.root);
  });
  return result;
}

/** One step that fails, for example on a read-only file, must not stop the ones after it. */
function step(ctx, problem, action) {
  try {
    action();
  } catch (error) {
    ctx.fail(`${problem}: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

function findClaude(ctx) {
  const name = ctx.windows ? 'claude.exe' : 'claude';
  const usualPlaces = [join(ctx.home, '.local', 'bin', name), join(ctx.home, '.claude', 'local', name)];
  return findOnPath(ctx, 'claude') ?? usualPlaces.find(pathExists) ?? null;
}

/** The file Claude Code keeps its MCP servers in. */
function claudeConfigFile(ctx) {
  const legacy = join(ctx.paths.claudeDir, '.config.json');
  return pathExists(legacy) ? legacy : join(ctx.env.CLAUDE_CONFIG_DIR || ctx.home, '.claude.json');
}

function allowedTools(root) {
  return readJson(join(root, 'install', 'claude-permissions.json')).data.allow;
}

function registerClaude(ctx, { root, node, server, firstMove }) {
  const agent = { name: 'claude', program: findClaude(ctx), file: claudeConfigFile(ctx), addVerb: 'add-json' };
  step(ctx, 'Could not allow the tools', () => allowTools(ctx, root, firstMove));
  registerWithCommand(ctx, agent, { type: 'stdio', command: 'node', args: [server], env: {} }, { root, node });
  repointClaudeProjects(ctx, { root, node, server });
  removeStaleClaudeMcp(ctx);
}

function allowTools(ctx, root, firstMove) {
  const file = ctx.paths.claudeSettings;
  const settings = readJson(file);
  if (!settings) return ctx.fail(notJson(ctx, file));

  const { data } = settings;
  const permissions = data.permissions ?? {};
  const allow = permissions.allow ?? [];
  if (!isObject(permissions) || !Array.isArray(allow)) {
    return ctx.fail(`${ctx.show(file)} has an unexpected "permissions" setting. It was left as it is.`);
  }
  // On the first move to the helper, firefox_attach_tab comes from an old
  // installer. Later it can only be the user's own choice.
  const kept = allow.filter((name) => name !== ALL_TOOLS && !(firstMove && name === ATTACH_TAB));
  const missing = allowedTools(root).filter((name) => !kept.includes(name));
  if (missing.length > 0 || kept.length !== allow.length) {
    data.permissions = { ...permissions, allow: [...kept, ...missing] };
    writeJson(file, data, settings.text);
  }
  const asks = [EVALUATE, ATTACH_TAB].filter((name) => !kept.includes(name)).map((name) => name.split('__').pop());
  ctx.ok(`Tools allowed in ${ctx.show(file)}.${asks.length > 0 ? ` Claude Code still asks before ${asks.join(' and ')}.` : ''}`);
}

/** `claude mcp add` without --scope registers for one project, and that entry wins over the user one. */
function claudeProjectEntries(data) {
  if (!isObject(data.projects)) return [];
  return Object.values(data.projects)
    .map((project) => project?.mcpServers)
    .filter((servers) => isObject(servers) && entryServer(servers[SERVER]) !== null);
}

function repointClaudeProjects(ctx, { root, node, server }) {
  const file = claudeConfigFile(ctx);
  const config = readJson(file);
  if (!config) return;
  let changed = 0;
  for (const servers of claudeProjectEntries(config.data)) {
    const old = servers[SERVER];
    const { entry } = updateEntry(old, { command: 'node', args: [server] }, node);
    if (isDeepStrictEqual(old, entry)) continue;
    rememberClone(ctx, entryRoot(old), root);
    servers[SERVER] = entry;
    changed++;
  }
  if (changed === 0) return;
  writeJson(file, config.data, config.text);
  ctx.ok(`Updated ${changed} project registration${changed === 1 ? '' : 's'} in ${ctx.show(file)}.`);
}

/** Older installers also wrote the server into a file that Claude Code does not read. */
function removeStaleClaudeMcp(ctx) {
  const file = ctx.paths.staleClaudeMcp;
  const result = removeFromFile(file, true);
  if (result === 'invalid') ctx.warn(notJson(ctx, file));
  if (result === 'removed') ctx.ok(`Removed an unused entry from ${ctx.show(file)}.`);
}

function unregisterClaude(ctx) {
  const file = claudeConfigFile(ctx);
  const user = unregisterWithCommand(ctx, { program: findClaude(ctx), file });
  if (user === 'invalid') return user;
  const config = readJson(file);
  const projects = claudeProjectEntries(config.data);
  for (const servers of projects) delete servers[SERVER];
  if (projects.length > 0) writeJson(file, config.data, config.text);
  return projects.length > 0 ? 'removed' : user;
}

function disallowTools(ctx) {
  const file = ctx.paths.claudeSettings;
  const settings = readJson(file);
  if (!settings) return 'invalid';
  const { data } = settings;
  if (!Array.isArray(data.permissions?.allow)) return 'absent';

  const ours = new Set([...allowedTools(ctx.packageRoot), ALL_TOOLS, ATTACH_TAB]);
  const kept = data.permissions.allow.filter((name) => !ours.has(name));
  if (kept.some((name) => String(name).startsWith('mcp__claudezilla__'))) {
    ctx.note(`${ctx.show(file)} still allows claudezilla tools that you added yourself.`);
  }
  if (kept.length === data.permissions.allow.length) return 'absent';

  if (kept.length > 0) data.permissions.allow = kept;
  else delete data.permissions.allow;
  if (Object.keys(data.permissions).length === 0) delete data.permissions;
  writeJson(file, data, settings.text);
  return 'removed';
}

// ---------------------------------------------------------------------------
// Antigravity
// ---------------------------------------------------------------------------

/** The app, IDE and CLI share the first file. The second is from older releases. */
const antigravityFile = (ctx) => join(ctx.paths.geminiDir, 'config', 'mcp_config.json');
const oldAntigravityFile = (ctx) => join(ctx.paths.geminiDir, 'antigravity', 'mcp_config.json');

function registerAntigravity(ctx, { root, node, server }) {
  // Antigravity is often started from the desktop, without the PATH of a shell.
  const defaults = { command: node, args: [server], env: { ...SCREENSHOT_ENV, ...socketEnv(ctx) } };
  registerInFile(ctx, antigravityFile(ctx), defaults, { root, node });
  const old = oldAntigravityFile(ctx);
  if (readJson(old)?.data.mcpServers?.[SERVER]) registerInFile(ctx, old, defaults, { root, node });
}

// ---------------------------------------------------------------------------
// Oh My Pi
// ---------------------------------------------------------------------------

/** One mcp.json per profile: OMP reads each on its own. */
function ompConfigFiles(ctx, profile) {
  const profiles = join(ctx.paths.ompDir, 'profiles');
  if (profile) return isDirectory(join(profiles, profile)) ? [join(profiles, profile, 'agent', 'mcp.json')] : [];
  const named = isDirectory(profiles)
    ? readdirSync(profiles).sort().map((name) => join(profiles, name, 'agent')).filter(isDirectory)
    : [];
  return [join(ctx.paths.ompDir, 'agent'), ...named].map((dir) => join(dir, 'mcp.json'));
}

const legacyOmpFile = (ctx) => join(ctx.paths.ompDir, 'mcp.json');

function registerOmp(ctx, { root, node, server, profile }) {
  const files = ompConfigFiles(ctx, profile);
  if (files.length === 0) {
    ctx.fail(`Profile "${profile}" was not found. Run "omp --profile ${profile}" once to create it, then run setup again.`);
  }
  const defaults = { command: 'node', args: [server], timeout: 120000, env: SCREENSHOT_ENV };
  for (const file of files) {
    step(ctx, `Could not change ${ctx.show(file)}`, () => registerInFile(ctx, file, defaults, { root, node }));
  }
  if (readJson(legacyOmpFile(ctx))?.data.mcpServers?.[SERVER]) {
    ctx.note(`OMP does not read ${ctx.show(legacyOmpFile(ctx))}. You can remove its claudezilla entry.`);
  }
}

// ---------------------------------------------------------------------------
// Pi
// ---------------------------------------------------------------------------

const piFile = (ctx) => join(ctx.paths.piDir, 'agent', 'mcp.json');

function registerPi(ctx, { root, node, server }) {
  const registered = registerInFile(ctx, piFile(ctx), { command: 'node', args: [server], env: SCREENSHOT_ENV }, { root, node });
  if (!registered) return;
  const { problem, note } = checkPi(ctx);
  if (problem) ctx.fail(`Not connected yet: ${problem}`);
  if (note) ctx.note(note);
}

/** Pi reads mcp.json itself since 0.99. Before that only an extension could. */
function checkPi(ctx) {
  const pi = findOnPath(ctx, 'pi');
  const version = pi && /(\d+)\.(\d+)\.\d+/.exec(ctx.run(pi, ['--version'], { cwd: ctx.home, env: ctx.env }).stdout);
  if (!version) return { note: 'Setup could not check your Pi version. Pi 0.99 or newer reads this file.' };

  const settings = readJson(join(ctx.paths.piDir, 'agent', 'settings.json'))?.data ?? {};
  const extension = JSON.stringify(settings.packages ?? []).includes('pi-mcp-');
  if (Number(version[1]) === 0 && Number(version[2]) < 99) {
    return extension
      ? { note: `Pi ${version[0]} needs an extension for MCP servers. Check with /mcp in Pi that yours reads this file, or update Pi to 0.99 or newer.` }
      : { problem: `Pi ${version[0]} cannot use MCP servers without an extension, and none is installed. Update Pi to 0.99 or newer.` };
  }
  if (!extension && Array.isArray(settings.extensions) && settings.extensions.includes('-builtin:mcp')) {
    return { problem: 'MCP support is turned off in Pi. Turn on "mcp" under Built-in in "pi config".' };
  }
  return {};
}

// ---------------------------------------------------------------------------
// Hermes
// ---------------------------------------------------------------------------

const hermesFile = (ctx) => join(ctx.paths.hermesDir, 'config.yaml');

function registerHermes(ctx, { server }) {
  const file = hermesFile(ctx);
  const text = readText(file) ?? '';
  if (mentionsServer(text, server)) return void ctx.ok(`MCP server registered in ${ctx.show(file)}.`);
  showBlock(ctx, file, text, `mcp_servers:
  claudezilla:
    command: node
    args: ${JSON.stringify([server])}
    env:
      CLAUDEZILLA_SCREENSHOT_FILES: "1"

skills:
  external_dirs: [~/.agents/skills]`);
  return 'manual';
}

// ---------------------------------------------------------------------------
// Skill
// ---------------------------------------------------------------------------

function linkSkill(ctx, skillsDir, root) {
  const link = join(skillsDir, SKILL);
  const target = skillFolder(root);
  if (pathExists(link)) {
    if (!isLink(link)) {
      return ctx.note(`${ctx.show(link)} is a copy, not a link. It was left as it is. To get skill updates, remove it and run setup again.`);
    }
    const current = resolve(skillsDir, readlinkSync(link));
    if (current === target) return ctx.ok(`Skill linked in ${ctx.show(skillsDir)}.`);
    if (!isOurSkillLink(link, current)) {
      return ctx.note(`${ctx.show(link)} links to ${ctx.show(current)}. It was left as it is.`);
    }
    rememberClone(ctx, resolve(current, '..', '..', '..'), root);
    unlinkSync(link);
  }
  mkdirSync(skillsDir, { recursive: true });
  // Windows allows junctions without administrator rights, symbolic links not.
  symlinkSync(target, link, ctx.windows ? 'junction' : 'dir');
  ctx.ok(`Skill linked in ${ctx.show(skillsDir)}.`);
}

// ---------------------------------------------------------------------------
// Old clones
// ---------------------------------------------------------------------------

/** Links in Claude Code's plugin folder, with the folders they stand for. */
function pluginLinks(ctx) {
  const dir = join(ctx.paths.claudeDir, 'plugins');
  if (!isDirectory(dir)) return [];
  return readdirSync(dir).map((name) => join(dir, name)).filter(isLink)
    .map((link) => ({ link, target: resolve(dir, readlinkSync(link)) }));
}

/** The focus-loop plugin is not part of the helper, so its link keeps a clone in use. */
export function rememberPluginClone(ctx, root) {
  for (const { target } of pluginLinks(ctx)) rememberClone(ctx, dirname(target), root);
}

/**
 * The parts of a JSON config that can start something. Agents also list every
 * folder they were opened in, which does not mean that they need it.
 */
function activeSettings(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return text;
  }
  if (!isObject(data)) return text;
  const { projects, permissions, ...rest } = data;
  const servers = isObject(projects) ? Object.values(projects).map((project) => project?.mcpServers) : [];
  return JSON.stringify([rest.mcpServers, rest.hooks, rest.env, rest.statusLine, servers]);
}

/**
 * Known config files and links that still name the clone after setup.
 * @returns {{users: string[], unreadable: string[]}}
 */
export function findCloneUsers(ctx, clone) {
  const users = [];
  const unreadable = [];
  const search = (path, uses) => {
    try {
      if (uses()) users.push(path);
    } catch {
      unreadable.push(path);
    }
  };
  const searchFile = (file, prepare = (text) => text) => search(file, () => mentionsFolder(ctx, prepare(readText(file) ?? ''), clone));
  const plugins = join(ctx.paths.claudeDir, 'plugins');

  for (const file of [claudeConfigFile(ctx), ctx.paths.claudeSettings, mercuryCliFile(ctx)]) searchFile(file, activeSettings);
  // Codex notes the folders it trusts as [projects."<folder>"].
  searchFile(codexConfigFile(ctx), (text) => text.replace(/^\s*\[projects\..*$/gm, ''));
  for (const file of [
    antigravityFile(ctx), oldAntigravityFile(ctx), piFile(ctx), mercuryAgentFile(ctx), hermesFile(ctx),
    join(plugins, 'installed_plugins.json'), join(plugins, 'known_marketplaces.json'),
  ]) searchFile(file);
  search(ctx.paths.ompDir, () => { ompConfigFiles(ctx).forEach((file) => searchFile(file)); });
  search(plugins, () => {
    for (const { link, target } of pluginLinks(ctx)) if (`${target}${sep}`.startsWith(clone + sep)) users.push(link);
  });
  if (ctx.platform === 'linux') {
    const units = join(ctx.home, '.config', 'systemd', 'user');
    search(units, () => {
      if (isDirectory(units)) readdirSync(units).filter((name) => name.endsWith('.service')).forEach((name) => searchFile(join(units, name)));
    });
  }
  return { users, unreadable };
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function fileRegistration(file) {
  const data = readJson(file)?.data;
  const entry = data?.mcpServers?.[SERVER];
  return { file, invalid: data === undefined, registered: isObject(entry), server: entryServer(entry), command: entry?.command };
}

/**
 * What the config files of an agent say about claudezilla.
 *
 * @returns {{file: string, registered: boolean, server: string|null, invalid?: boolean,
 *   command?: string, manual?: boolean, problem?: string, note?: string}[]}
 *   `manual`: setup cannot register here itself
 */
export function readRegistrations(ctx, agent, { server, profile }) {
  switch (agent) {
    case 'claude': return [fileRegistration(claudeConfigFile(ctx))];
    case 'codex': return [codexRegistration(ctx, server)];
    case 'antigravity': {
      const old = fileRegistration(oldAntigravityFile(ctx));
      return [fileRegistration(antigravityFile(ctx)), ...(old.registered ? [old] : [])];
    }
    case 'omp': return ompConfigFiles(ctx, profile).map(fileRegistration);
    case 'pi': {
      const found = fileRegistration(piFile(ctx));
      return [found.registered ? { ...found, ...checkPi(ctx) } : found];
    }
    case 'mercury': return mercuryRegistrations(ctx, server, fileRegistration);
    default: return [{ file: hermesFile(ctx), manual: true, ...readYamlRegistration(readText(hermesFile(ctx)) ?? '', server) }];
  }
}

// ---------------------------------------------------------------------------
// Uninstall
// ---------------------------------------------------------------------------

/** @returns {boolean} false when a file could not be cleaned */
export function unregisterAgents(ctx) {
  let clean = true;
  const attempt = (file, action) => {
    try {
      const result = action();
      if (result === 'removed') ctx.ok(`Removed claudezilla from ${ctx.show(file)}.`);
      if (result === 'invalid') {
        clean = false;
        ctx.warn(`${ctx.show(file)} is not valid JSON. It was left as it is. Remove its claudezilla entries by hand.`);
      }
    } catch (error) {
      clean = false;
      ctx.warn(`Could not change ${ctx.show(file)}: ${error.message}.`);
    }
  };

  attempt(ctx.paths.claudeSettings, () => disallowTools(ctx));
  attempt(claudeConfigFile(ctx), () => unregisterClaude(ctx));
  attempt(ctx.paths.staleClaudeMcp, () => removeFromFile(ctx.paths.staleClaudeMcp, true));
  attempt(codexConfigFile(ctx), () => unregisterCodex(ctx));
  attempt(mercuryCliFile(ctx), () => unregisterMercuryCli(ctx));
  attempt(mercuryAgentFile(ctx), () => unregisterMercuryAgent(ctx));
  attempt(ctx.paths.ompDir, () => {
    for (const file of [...ompConfigFiles(ctx), legacyOmpFile(ctx)]) attempt(file, () => removeFromFile(file));
  });
  for (const file of [antigravityFile(ctx), oldAntigravityFile(ctx), piFile(ctx)]) attempt(file, () => removeFromFile(file));
  attempt(hermesFile(ctx), () => {
    if (!readYamlRegistration(readText(hermesFile(ctx)) ?? '', '').registered) return;
    ctx.note(`${ctx.show(hermesFile(ctx))} still has a claudezilla entry. Remove it by hand.`);
  });

  const skillFolders = [
    ctx.paths.claudeSkills, ctx.paths.agentSkills, join(ctx.paths.geminiDir, 'config', 'skills'), join(ctx.paths.mercuryDir, 'skills'),
  ];
  for (const dir of skillFolders) {
    const link = join(dir, SKILL);
    attempt(dir, () => {
      if (!isLink(link) || !isOurSkillLink(link, resolve(dir, readlinkSync(link)))) return 'absent';
      unlinkSync(link);
      return 'removed';
    });
  }
  return clean;
}
