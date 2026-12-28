/** File operations shared by the setup commands. */

import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** True when something is at this path, a dangling link included. */
export function pathExists(path) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function isDirectory(path) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

export function isLink(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/** Text of a file, or null when there is none. */
export function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Rename, waiting out short locks. On Windows a virus scanner or indexer often
 * holds a new file for a moment.
 */
export function renameWithRetry(from, to) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const locked = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);
      if (!locked || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export function removeTree(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Copy a folder. Links are skipped: the package has none that matter. */
export function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else if (entry.isFile()) copyFileSync(source, target);
  }
}

/** Follow a chain of links to the file it stands for, which may not exist yet. */
function linkTarget(path) {
  let current = path;
  for (let hops = 0; hops < 40; hops++) {
    if (!isLink(current)) return current;
    current = resolve(realpathSync(dirname(current)), readlinkSync(current));
  }
  throw new Error(`too many links: ${path}`);
}

/**
 * Replace a file in one step. Does nothing when the content is already right.
 *
 * @param {object} [options]
 * @param {number} [options.mode] - Mode to set; default: keep, or 0644 for a new file
 * @param {boolean} [options.followLink] - Write to the file a link points to (default), or replace the link
 */
export function writeFileAtomic(path, text, { mode, followLink = true } = {}) {
  const target = followLink ? linkTarget(path) : path;
  const existing = isLink(target) ? undefined : statSync(target, { throwIfNoEntry: false });
  const wantedMode = mode ?? (existing ? existing.mode & 0o777 : 0o644);
  if (existing && readFileSync(target, 'utf8') === text) {
    if ((existing.mode & 0o777) !== wantedMode) chmodSync(target, wantedMode);
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.claudezilla-${process.pid}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: wantedMode });
    chmodSync(temporary, wantedMode);
    renameWithRetry(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Read a JSON config file.
 * @returns {{data: object, text: string|null} | null} null when it is not a JSON object
 */
export function readJson(path) {
  const text = readText(path);
  if (text === null || text.trim() === '') return { data: {}, text };
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    return isObject(data) ? { data, text } : null;
  } catch {
    return null;
  }
}

/** Write a JSON config file back in the layout it had. */
export function writeJson(path, data, previousText) {
  const text = previousText ?? '';
  const body = text.replace(/^\uFEFF/, '').trim();
  const oneLine = body.length > 2 && !body.includes('\n');
  const indent = oneLine ? undefined : /\n([ \t]+)"/.exec(body)?.[1] ?? '  ';
  let next = JSON.stringify(data, null, indent);
  if (body === '' || /\n$/.test(text)) next += '\n';
  if (text.includes('\r\n')) next = next.replace(/\n/g, '\r\n');
  writeFileAtomic(path, next);
}
