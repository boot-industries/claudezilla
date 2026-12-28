/**
 * Helper version check.
 *
 * Firefox updates the add-on on its own; the helper (native host + MCP server)
 * only changes when the user runs the setup command. When the add-on is newer,
 * the agent is told once so it can pass the command on to the user.
 */

export const SETUP_COMMAND = 'npx -y claudezilla@latest setup';

/**
 * Numeric comparison of dotted versions ("0.7.10" is newer than "0.7.9").
 * @param {string} a
 * @param {string} b
 * @returns {boolean} true when a is older than b; false when either is not a version
 */
export function isOlderVersion(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*/.exec(String(v))?.[0] ?? '').split('.').map(Number);
  if (!/^\d/.test(String(a)) || !/^\d/.test(String(b))) return false;
  const [left, right] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

/**
 * Text for the agent when the running helper is older than the add-on.
 *
 * @param {object} versions
 * @param {string} versions.running - version this process was started with
 * @param {string} versions.installed - version now on disk; newer than
 *   `running` when setup ran after this session started
 * @param {string|undefined} versions.extension - version the add-on reports
 * @returns {string|null} null when nothing needs to be said
 */
export function helperNotice({ running, installed, extension }) {
  if (!isOlderVersion(running, extension)) return null;
  if (!isOlderVersion(installed, extension)) {
    return `Claudezilla notice: the helper was updated to ${installed}, but this session still runs ${running}. ` +
      'Tell the user to restart this agent session. Browser tools keep working until then.';
  }
  return `Claudezilla notice: the helper (${installed}) is older than the Firefox add-on (${extension}). ` +
    `Browser tools keep working. To update it, the user can run this in a terminal: ${SETUP_COMMAND} ` +
    '- then restart Firefox and this agent session. Do not run it without asking the user.';
}
