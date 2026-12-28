#!/usr/bin/env node
/**
 * Build the npm package: stage it in dist/npm, pack it to dist/claudezilla-<version>.tgz.
 *
 * The MCP server's dependencies are bundled, installed from mcp/package-lock.json,
 * so a user's machine never resolves dependencies. They sit in the package root:
 * npm pack leaves nested node_modules folders out.
 */

import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOnPath, runCommand } from '../setup/commands.mjs';
import { createContext } from '../setup/context.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare'];

/** Files the installed helper cannot work without. */
const REQUIRED = [
  'package.json', 'LICENSE', 'README.md', 'setup/cli.mjs', 'host/index.js', 'host/package.json', 'mcp/server.js',
  'mcp/package.json', 'install/claude-permissions.json', 'plugin/skills/claudezilla-browser/SKILL.md',
  'node_modules/@modelcontextprotocol/sdk/package.json',
];

/** Machine-specific or development files that must never ship. */
const FORBIDDEN = [
  /^host\/(run\.sh|host\.bat)$/,
  /^(mcp|host|setup)\/node_modules\//,
  /^(?!node_modules\/).*(\.test\.|\.log$|\.token$|\.sock$|\.tmp$)/,
  /(^|\/)(\.DS_Store|\.npmrc|\.env[^/]*)$/,
];

const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

/** @returns {string} the version all parts agree on */
export function checkVersions(root = ROOT) {
  const lock = readJson(root, 'mcp/package-lock.json');
  const versions = {
    'extension/manifest.json': readJson(root, 'extension/manifest.json').version,
    'package.json': readJson(root, 'package.json').version,
    'host/package.json': readJson(root, 'host/package.json').version,
    'mcp/package.json': readJson(root, 'mcp/package.json').version,
    'mcp/package-lock.json': lock.version,
    'mcp/package-lock.json packages[""]': lock.packages[''].version,
  };
  if (new Set(Object.values(versions)).size !== 1) {
    const list = Object.entries(versions).map(([file, version]) => `  ${version}  ${file}`).join('\n');
    throw new Error(`Versions differ. Set them all to the release version:\n${list}`);
  }
  return versions['package.json'];
}

/** Copy the package's own files, without the bundled dependencies. */
export function stageFiles(outDir, root = ROOT) {
  const copyMatching = (dir, pattern) => {
    mkdirSync(join(outDir, dir), { recursive: true });
    for (const name of readdirSync(join(root, dir))) {
      if (pattern.test(name)) copyFileSync(join(root, dir, name), join(outDir, dir, name));
    }
  };
  copyMatching('setup', /\.mjs$/);
  copyMatching('host', /(\.js|^package\.json)$/);
  copyMatching('mcp', /(\.js|^package\.json)$/);
  copyMatching('install', /^claude-permissions\.json$/);
  copyMatching('plugin/skills/claudezilla-browser', /\.md$/);
  copyFileSync(join(root, 'LICENSE'), join(outDir, 'LICENSE'));
  copyFileSync(join(root, 'setup/README.md'), join(outDir, 'README.md'));

  const repo = readJson(root, 'package.json');
  const { dependencies } = readJson(root, 'mcp/package.json');
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify({
    name: 'claudezilla',
    version: repo.version,
    description: 'Let your coding agent use Firefox: installs the Claudezilla helper for Claude Code, OMP and other MCP clients',
    keywords: [...repo.keywords, 'mcp'],
    homepage: 'https://claudezilla.com',
    bugs: 'https://github.com/boot-industries/claudezilla/issues',
    repository: { type: 'git', url: 'git+https://github.com/boot-industries/claudezilla.git' },
    license: repo.license,
    author: repo.author,
    type: 'module',
    bin: { claudezilla: 'setup/cli.mjs' },
    files: ['setup', 'host', 'mcp', 'install', 'plugin'],
    engines: readJson(root, 'mcp/package.json').engines,
    dependencies,
    bundleDependencies: Object.keys(dependencies),
  }, null, 2)}\n`);
}

function npm(args, cwd) {
  const file = findOnPath(createContext(), 'npm');
  if (!file) throw new Error('npm was not found on PATH.');
  const result = runCommand(file, args, { cwd, timeout: 300000 });
  if (!result.ok) throw new Error(`npm ${args[0]} failed:\n${result.message}`);
  return result.stdout;
}

/** Install the locked MCP dependencies and move them to the package root. */
function bundleDependencies(stage, workDir) {
  mkdirSync(workDir, { recursive: true });
  for (const name of ['package.json', 'package-lock.json']) copyFileSync(join(ROOT, 'mcp', name), join(workDir, name));
  npm(['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], workDir);
  // Links to dependency commands and npm's own bookkeeping are of no use to the helper.
  rmSync(join(workDir, 'node_modules/.bin'), { recursive: true, force: true });
  rmSync(join(workDir, 'node_modules/.package-lock.json'), { force: true });
  renameSync(join(workDir, 'node_modules'), join(stage, 'node_modules'));
  rmSync(workDir, { recursive: true });
}

function* packageManifests(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* packageManifests(path);
    else if (entry.name === 'package.json') yield path;
  }
}

/** Fail on anything npm would run while installing the package. */
export function checkInstallScripts(stage) {
  for (const file of packageManifests(stage)) {
    const scripts = Object.keys(readJson(file).scripts ?? {}).filter((name) => INSTALL_SCRIPTS.includes(name));
    // `prepare` of a dependency only runs for git installs.
    const active = file === join(stage, 'package.json') ? scripts : scripts.filter((name) => name !== 'prepare');
    const native = statSync(join(dirname(file), 'binding.gyp'), { throwIfNoEntry: false });
    if (active.length > 0 || native) {
      throw new Error(`Install scripts are not allowed: ${relative(stage, file)} (${active.join(', ') || 'binding.gyp'})`);
    }
  }
}

export function checkPackedFiles(files) {
  const forbidden = files.filter((file) => FORBIDDEN.some((pattern) => pattern.test(file)));
  if (forbidden.length > 0) throw new Error(`These files must not be published:\n  ${forbidden.join('\n  ')}`);
  const missing = REQUIRED.filter((file) => !files.includes(file));
  if (missing.length > 0) throw new Error(`These files are missing from the package:\n  ${missing.join('\n  ')}`);
}

/** @returns {{tarball: string, version: string, files: string[], size: number}} */
export function buildPackage(outDir = join(ROOT, 'dist')) {
  const version = checkVersions();
  const stage = join(outDir, 'npm');
  const workDir = join(outDir, 'npm-dependencies');
  rmSync(stage, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  stageFiles(stage);
  bundleDependencies(stage, workDir);
  checkInstallScripts(stage);

  const output = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', outDir], stage));
  const [packed] = Object.values(output); // a list, or an object keyed by package name in newer npm
  const files = packed.files.map((file) => file.path);
  const tarball = join(outDir, `claudezilla-${version}.tgz`);
  try {
    checkPackedFiles(files);
  } catch (error) {
    rmSync(tarball, { force: true });
    throw error;
  }
  return { tarball, version, files, size: statSync(tarball).size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { tarball, files, size } = buildPackage();
    console.log(`${relative(process.cwd(), tarball)}: ${files.length} files, ${(size / 1024).toFixed(0)} KB`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
