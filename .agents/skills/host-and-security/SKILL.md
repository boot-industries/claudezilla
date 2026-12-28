---
name: host-and-security
description: Reference for native messaging, the IPC socket, CLAUDEZILLA_* environment variables, the security model and supply chain hardening. Read before changing host/, mcp/, install/, CI workflows or dependencies.
---

## Native Messaging

- Protocol: JSON over stdin/stdout with 4-byte length header
- Host manifest: `~/.mozilla/native-messaging-hosts/claudezilla.json` (Linux), `~/Library/Application Support/Mozilla/NativeMessagingHosts/claudezilla.json` (macOS), `%APPDATA%\claudezilla\claudezilla.json` plus an HKCU registry key (Windows)
- Max message: 1MB (host->ext), 10MB (ext->host; host-side cap, the protocol allows 4GB)
- An oversized or malformed ext->host frame is skipped and the host keeps running; the request it answered fails (`RESPONSE_TOO_LARGE` when over the cap)
- Every tool except `firefox_diagnose` takes an optional request `timeout` (5000-300000 ms, default: 150000); for `firefox_wait_for`, `timeout` is its own page wait
- **Socket path:** XDG_RUNTIME_DIR -> `~/.claudezilla/` (mode 0700) -> tmpdir()
- **Override (POSIX only):** `CLAUDEZILLA_IPC_DIR` puts the socket, auth token and debug log in that directory (mode 0700; an existing directory is chmod'ed to 0700). The host is launched by Firefox and inherits the *browser's* environment, while the MCP server resolves the path from *its own* environment at module load — so both must carry the same value, and the MCP server must be restarted after a change. Windows uses a fixed named pipe and a `%LOCALAPPDATA%` token path, so the variable is ignored there.
- **Windows:** `host.bat` wrapper (not `args` manifest field)
- **Optional on-demand start:** `CLAUDEZILLA_AUTOSTART_CMD` starts the browser when the host is not reachable. The command is an argv vector (a JSON array, or a plain string split on whitespace), executed with `execFile` and never through a shell. The readiness check is a connection attempt, not a file check, so it works with the Windows named pipe. Listing the tools never starts the browser; the first tool call does. `CLAUDEZILLA_AUTOSTART_WAIT_MS` (default 45 s) bounds the wait for the socket; `CLAUDEZILLA_AUTOSTART_RETRY_COOLDOWN_MS` (default 60 s) throttles retries after a failed start.

## Security

- Socket chmod'ed to 0600 right after `listen()`, buffer limit 10MB
- URL schemes whitelisted: `http:`, `https:`, `about:`, `file:`
- CSS selectors validated (1000 char limit)
- Expression validation blocks dangerous patterns in `evaluate`
- Path security: null byte, traversal, UNC injection prevention
- Error capture opt-in (uncaught errors and rejections only), request bodies never captured
- Host debug log capped at 10 MB (rotated to `.1`), records command names, not parameters, plus the working directory at start and the session ID and first 50 characters of a focus-loop prompt; the extension console still prints raw host messages (known gap)
- Screenshot `savePath` confined to temp/working directories with a matching extension, written 0600 without following symlinks
- Auth token comparison via `crypto.timingSafeEqual()`; never pass the token in argv (the stop hook hands it to `jq` through the environment)
- `firefox_evaluate` and `firefox_attach_tab` are not pre-approved: they are absent from `install/claude-permissions.json`, and the installers remove a `firefox_attach_tab` entry written by an earlier release
- `runtime.onMessage` is whitelisted per sender: a content script may only send `openPopup`, the popup only `ping`, `version`, `getLoopState` and `stopLoop`
- Explicit CSP in manifest: `script-src 'self'; object-src 'self'`
- `quitBrowser` is refused unless `CLAUDEZILLA_ALLOW_QUIT=1` is in the browser's environment (the host inherits it from Firefox, never from the socket client); no MCP tool exposes it

### Supply Chain Hardening (v0.6.4)

- `ignore-scripts=true` in `.npmrc` (root, `mcp/`, `worker/`) — blocks postinstall hook attacks
- All direct dependency versions pinned to exact (no `^`/`~` ranges)
- pnpm with strict dependency isolation for development and CI (root, `mcp/`, `worker/`); the installers run `npm ci` in `mcp/` against `mcp/package-lock.json`
- When `mcp/pnpm-lock.yaml` changes, regenerate the npm lockfile from nothing: `cd mcp && rm package-lock.json && npm install --package-lock-only --ignore-scripts`. Without the `rm`, npm keeps the old transitive versions, vulnerable ones included. Then run `npm audit --package-lock-only`
- GitHub Actions SHA-pinned (no mutable tags)
- All CI workflows have explicit `permissions:` blocks
- Bot-detection in `dep-audit.yml` flags Dependabot/Renovate PRs
- macOS/Linux install scripts use the `--ignore-scripts` flag; the Windows installer relies on `mcp/.npmrc` (`ignore-scripts=true`)
- Lockfiles committed: pnpm for root, `mcp/`, `host/` and `worker/`, plus npm for `mcp/`

See [SECURITY.md](../../../SECURITY.md) for full security model.

