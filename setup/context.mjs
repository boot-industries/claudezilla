/**
 * Everything the setup commands need to know about the machine they run on.
 *
 * The platform, environment, home folder and command runner can be replaced, so
 * the Windows paths and registry calls are testable on any system.
 */

import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from './commands.mjs';

export const SETUP_COMMAND = 'npx -y claudezilla@latest setup';
export const ADDON_URL = 'https://addons.mozilla.org/firefox/addon/claudezilla/';

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function createContext({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  packageRoot = PACKAGE_ROOT,
  run = runCommand,
  print = console.log,
} = {}) {
  const windows = platform === 'win32';
  const warn = (text) => print(`  [warn] ${text}`);
  const ctx = {
    platform,
    windows,
    env,
    home,
    packageRoot,
    run,
    print,
    paths: resolvePaths(platform, env, home),
    /** Old git clones that something still pointed into when setup started. */
    clones: new Set(),
    /** Shorten a path for display. */
    show: (path) => (path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path),
    ok: (text) => print(`  [ok]   ${text}`),
    note: (text) => print(`  [note] ${text}`),
    warn,
    /** Set by fail(): the agent at hand is not fully connected. */
    failed: false,
    fail: (text) => {
      ctx.failed = true;
      warn(text);
    },
  };
  return ctx;
}

function resolvePaths(platform, env, home) {
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const shared = {
    claudeDir,
    claudeSettings: join(claudeDir, 'settings.json'),
    staleClaudeMcp: join(claudeDir, 'mcp.json'),
    claudeSkills: join(claudeDir, 'skills'),
    agentSkills: join(home, '.agents', 'skills'),
    codexDir: env.CODEX_HOME || join(home, '.codex'),
    geminiDir: join(home, '.gemini'),
    ompDir: join(home, '.omp'),
    hermesDir: env.HERMES_HOME || join(home, '.hermes'),
    piDir: join(home, '.pi'),
    mercuryDir: join(home, '.mercury'),
  };

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const dataDir = join(localAppData, 'claudezilla');
    return {
      ...shared,
      mercuryCliDir: env.QUICKSILVER_CONFIG_DIR || join(localAppData, 'Quicksilver'),
      dataDir,
      helper: join(dataDir, 'helper'),
      nativeManifest: join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'claudezilla', 'claudezilla.json'),
    };
  }

  const dataDir = join(home, '.claudezilla');
  return {
    ...shared,
    mercuryCliDir: env.QUICKSILVER_CONFIG_DIR || join(home, '.quicksilver'),
    dataDir,
    helper: join(dataDir, 'helper'),
    nativeManifest: platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Mozilla', 'NativeMessagingHosts', 'claudezilla.json')
      : join(home, '.mozilla', 'native-messaging-hosts', 'claudezilla.json'),
  };
}
