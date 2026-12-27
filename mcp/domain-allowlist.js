/**
 * Domain patterns for firefox_set_config.allowedDomains.
 *
 * Deliberately free of imports and side effects, so it can be tested without
 * starting the MCP server.
 */

/**
 * @param {string} hostname
 * @param {string[]} patterns - "example.com" matches that host only;
 *   "*.example.com" matches example.com and every subdomain, at any depth
 * @returns {boolean}
 */
export function domainAllowed(hostname, patterns) {
  return patterns.some((pattern) => {
    if (!pattern.startsWith('*.')) return hostname === pattern;
    const base = pattern.slice(2);
    return hostname === base || hostname.endsWith(`.${base}`);
  });
}
