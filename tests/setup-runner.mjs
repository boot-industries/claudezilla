// Runs the setup CLI for another platform and with a fake registry, so Windows
// behavior is testable anywhere and no test writes to a real registry.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { STUB_DIR, STUB_PACKAGE, STUB_PLATFORM, STUB_REGISTRY } = process.env;
const load = (file) => import(pathToFileURL(join(STUB_PACKAGE, 'setup', file)).href);
const { createContext } = await load('context.mjs');
const { runCommand } = await load('commands.mjs');
const { main } = await load('main.mjs');

function fakeReg([action, key, ...rest]) {
  const keys = existsSync(STUB_REGISTRY) ? JSON.parse(readFileSync(STUB_REGISTRY, 'utf8')) : {};
  if (action === 'query') {
    return key in keys
      ? { ok: true, stdout: `\r\n${key}\r\n    (Default)    REG_SZ    ${keys[key]}\r\n\r\n`, message: '' }
      : { ok: false, stdout: '', message: 'ERROR: The system was unable to find the specified registry key or value.' };
  }
  if (action === 'add') {
    if (rest.join(' ') !== `/ve /t REG_SZ /d ${rest[4]} /f`) return { ok: false, stdout: '', message: 'bad arguments' };
    keys[key] = rest[4];
  } else delete keys[key];
  writeFileSync(STUB_REGISTRY, JSON.stringify(keys));
  return { ok: true, stdout: '', message: '' };
}

function run(file, args, options) {
  if (/reg\.exe$/.test(file)) return fakeReg(args);
  if (file.endsWith('.cmd') && process.platform !== 'win32') {
    const stub = join(STUB_DIR, `${basename(file, '.cmd')}.mjs`);
    const { status, stdout, stderr } = spawnSync(process.execPath, [stub, ...args], { ...options, encoding: 'utf8' });
    return { ok: status === 0, stdout, message: stderr };
  }
  return runCommand(file, args, options);
}

process.exitCode = main(process.argv.slice(2), createContext({ platform: STUB_PLATFORM, home: process.env.HOME, run }));
