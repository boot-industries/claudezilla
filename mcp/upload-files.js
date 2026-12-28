/**
 * Local files for firefox_upload_file: which paths the agent may send to a
 * page, and the pieces the files travel in.
 */

import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, delimiter, extname, parse, relative, resolve, sep } from 'path';

/** Total size of one call. Matches MAX_UPLOAD_BYTES in extension/background.js. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 50;

/** Raw bytes per piece. Native messaging caps a host-to-extension message at 1 MB, base64 included. */
export const UPLOAD_CHUNK_BYTES = 512 * 1024;

// The file picker sets File.type from the extension, and pages check it.
// Unlisted extensions get '', as they do in the browser.
const MIME_TYPES = {
  avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', ico: 'image/x-icon', jpeg: 'image/jpeg', jpg: 'image/jpeg',
  png: 'image/png', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', webp: 'image/webp',
  aac: 'audio/aac', flac: 'audio/flac', m4a: 'audio/mp4', mp3: 'audio/mpeg', oga: 'audio/ogg', ogg: 'audio/ogg', wav: 'audio/wav',
  mov: 'video/quicktime', mp4: 'video/mp4', webm: 'video/webm',
  css: 'text/css', csv: 'text/csv', htm: 'text/html', html: 'text/html', ics: 'text/calendar', js: 'text/javascript',
  json: 'application/json', md: 'text/markdown', txt: 'text/plain', xml: 'text/xml', yaml: 'application/yaml', yml: 'application/yaml',
  doc: 'application/msword', eml: 'message/rfc822', epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odp: 'application/vnd.oasis.opendocument.presentation', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text', pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', rtf: 'application/rtf',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '7z': 'application/x-7z-compressed', gz: 'application/gzip', tar: 'application/x-tar', zip: 'application/zip',
};

/**
 * Directories files may be uploaded from, as real paths so symlinks cannot
 * widen them: the temp directory, the working directory, and what the user
 * lists in CLAUDEZILLA_UPLOAD_DIRS. A client started in the home directory or
 * at the file system root would open up everything, so that working directory
 * does not count.
 */
export function uploadRoots({ env = process.env, cwd = process.cwd(), home = homedir() } = {}) {
  const real = (dir) => {
    try {
      return realpathSync(dir);
    } catch {
      return null;
    }
  };
  const roots = [tmpdir()];
  if (process.platform !== 'win32') roots.push('/tmp');
  const workDir = real(cwd);
  if (workDir && workDir !== real(home) && workDir !== parse(workDir).root) roots.push(workDir);
  for (const dir of (env.CLAUDEZILLA_UPLOAD_DIRS ?? '').split(delimiter)) {
    if (dir.trim()) roots.push(dir.trim().replace(/^~(?=$|[\\/])/, () => home));
  }
  return [...new Set(roots.map(real).filter(Boolean))];
}

/**
 * Check one path against the allowed directories.
 * SECURITY: the path is chosen by the agent. It is checked as a real path, so
 * neither `..` nor a symlink leads out, and hidden files and folders inside an
 * allowed directory (.env, .ssh, .git) are refused.
 * @returns {string} Real path
 */
function checkUploadPath(path, roots) {
  if (typeof path !== 'string' || !path) throw new Error('paths must contain non-empty strings');
  if (path.includes('\0')) throw new Error('path contains null byte');
  let realPath;
  try {
    realPath = realpathSync(resolve(path));
  } catch {
    throw new Error(`File not found: ${path}`);
  }
  const inside = roots
    .filter((root) => realPath.startsWith(root.endsWith(sep) ? root : root + sep))
    .map((root) => relative(root, realPath));
  if (inside.length === 0) {
    throw new Error(`Not allowed to upload ${path}: it is outside of ${roots.join(', ')}. ` +
      'Only the user can allow more directories, with CLAUDEZILLA_UPLOAD_DIRS in the environment of the claudezilla MCP server.');
  }
  if (inside.every((rest) => rest.split(sep).some((part) => part.startsWith('.')))) {
    throw new Error(`Not allowed to upload ${path}: hidden files and folders are refused`);
  }
  return realPath;
}

/**
 * Read the files of one upload.
 * @param {string[]} paths
 * @param {string[]} roots - Allowed directories, from uploadRoots()
 * @returns {{name: string, type: string, lastModified: number, bytes: Buffer}[]}
 */
export function readUploadFiles(paths, roots = uploadRoots()) {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('paths must be a non-empty array of file paths');
  if (paths.length > MAX_UPLOAD_FILES) throw new Error(`Too many files: ${paths.length} (max ${MAX_UPLOAD_FILES} per call)`);

  let total = 0;
  return paths.map((path) => {
    const realPath = checkUploadPath(path, roots);
    // Before opening: open() on a FIFO would block the server.
    if (!statSync(realPath).isFile()) throw new Error(`Not a regular file: ${path}`);
    const fd = openSync(realPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const { size, mtimeMs } = fstatSync(fd);
      total += size;
      if (total > MAX_UPLOAD_BYTES) {
        throw new Error(`Files are too large: the limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB per call`);
      }
      // The name the caller used, as the file picker does for a symlink
      const name = basename(resolve(path));
      const type = MIME_TYPES[extname(name).slice(1).toLowerCase()] ?? '';
      return { name, type, lastModified: Math.round(mtimeMs), bytes: readFileSync(fd) };
    } finally {
      closeSync(fd);
    }
  });
}

/**
 * Split files into the messages that carry them.
 * @param {{bytes: Buffer}[]} files
 * @yields {{file: number, index: number, data: string}} base64 piece `index` of file number `file`
 */
export function* uploadChunks(files) {
  for (const [file, { bytes }] of files.entries()) {
    for (let index = 0; index * UPLOAD_CHUNK_BYTES < bytes.length; index++) {
      const start = index * UPLOAD_CHUNK_BYTES;
      yield { file, index, data: bytes.toString('base64', start, start + UPLOAD_CHUNK_BYTES) };
    }
  }
}
