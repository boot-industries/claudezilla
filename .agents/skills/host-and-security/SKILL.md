---
name: host-and-security
description: Reference for native messaging, the IPC socket, CLAUDEZILLA_* environment variables, the security model and supply chain hardening. Also covers the setup command and the npm package. Read before changing host/, mcp/, setup/, scripts/, install/, CI workflows or dependencies.
---

## Native Messaging

- Protocol: JSON over stdin/stdout with 4-byte length header
- Host manifest: `~/.mozilla/native-messaging-hosts/claudezilla.json` (Linux), `~/Library/Application Support/Mozilla/NativeMessagingHosts/claudezilla.json` (macOS), `%APPDATA%\claudezilla\claudezilla.json` plus an HKCU registry key (Windows)
- Max message: 1MB (host->ext), 10MB (ext->host; host-side cap, the protocol allows 4GB)
- An oversized or malformed ext->host frame is skipped and the host keeps running; the request it answered fails (`RESPONSE_TOO_LARGE` when over the cap)
- Every tool except `firefox_diagnose` takes an optional request `timeout` (5000-300000 ms, default: 150000); for `firefox_wait_for`, `timeout` is its own page wait
- **Socket path:** XDG_RUNTIME_DIR -> `~/.claudezilla/` (mode 0700) -> tmpdir()
- **Override (POSIX only):** `CLAUDEZILLA_IPC_DIR` puts the socket, auth token and debug log in that directory (mode 0700; an existing directory is chmod'ed to 0700). The host is launched by Firefox and inherits the *browser's* environment, while the MCP server resolves the path from *its own* environment at module load — so both must carry the same value, and the MCP server must be restarted after a change. Windows uses a fixed named pipe and a `%LOCALAPPDATA%` token path, so the variable is ignored there.
- **Wrapper that Firefox starts:** `host/run.sh` in the helper folder; on Windows `%LOCALAPPDATA%\claudezilla\host.bat`, next to the helper folder (not the `args` manifest field), because Windows does not rename a folder that a running process works in
- **Optional on-demand start:** `CLAUDEZILLA_AUTOSTART_CMD` starts the browser when the host is not reachable. The command is an argv vector (a JSON array, or a plain string split on whitespace), executed with `execFile` and never through a shell. The readiness check is a connection attempt, not a file check, so it works with the Windows named pipe. Listing the tools never starts the browser; the first tool call does. `CLAUDEZILLA_AUTOSTART_WAIT_MS` (default 45 s) bounds the wait for the socket; `CLAUDEZILLA_AUTOSTART_RETRY_COOLDOWN_MS` (default 60 s) throttles retries after a failed start.

## Setup and Updates

- `npx -y claudezilla@latest setup` installs and updates; `status` changes nothing; `uninstall` removes. Code: `setup/` (`cli.mjs` entry, `main.mjs` commands, `helper.mjs` helper folder and Firefox registration, `agents.mjs` agents and skill links, `servers.mjs` shared server-entry code, `codex.mjs`, `mercury.mjs`)
- Helper folder: `~/.claudezilla/helper` (Windows: `%LOCALAPPDATA%\claudezilla\helper`), swapped in by rename
- Setup is never automatic: nothing in the add-on, host or MCP server runs it
- Default target: every agent found. Through their own command: Claude Code, Codex, Mercury CLI, Mercury Agent (new entry only). In their JSON file: Antigravity, OMP, Pi. Always printed: Hermes Agent. Printed when a change is not safe: a Codex entry with settings that `codex mcp add` would drop, an existing Mercury Agent entry, a missing `codex` or Mercury Agent command
- Entries that use a web address are left alone. If only an agent fails, setup exits 0 and names the agent; `status --strict` exits 1
- The setup tests use stubs for the agent programs. Do not write that an agent is tested unless the real program was used
- Old clones: setup names what still uses the clone, including links in `~/.claude/plugins` (focus-loop plugin), and never changes those links
- Existing `claudezilla` entries keep their environment and other settings; only the start command moves to the new helper
- Contributors: `cd mcp && npm ci --ignore-scripts`, then `node setup/cli.mjs setup --dev` (`npm run setup:dev`) registers the checkout in place. Without `--dev`, setup refuses to run from a checkout
- `install/linux-headless.sh`: `setup --dev` plus a headless Firefox profile, `start-browser.sh` and a systemd user unit
- Never run setup or uninstall against your real home folder in a test. The tests use a temporary one
- **Helper older than the add-on:** the popup and welcome page show it (`checkHelper` in `extension/background.js`), and `mcp/helper-version.js` tells the agent once per session, after the first successful call; `firefox_diagnose` reports `helper_version`. When the helper on disk is already new, the notice asks for a restart of the agent session instead
- **npm package:** `npm run build:package` (`scripts/build-package.mjs`) writes `dist/claudezilla-<version>.tgz`. It fails unless `package.json`, `extension/manifest.json`, `host/package.json`, `mcp/package.json` and `mcp/package-lock.json` have the same version

## Security

- Socket chmod'ed to 0600 right after `listen()`, buffer limit 10MB
- URLs whitelisted: `http:`, `https:` and `about:blank`
- CSS selectors validated (1000 char limit)
- Expression validation blocks dangerous patterns in `evaluate`
- Path security: null byte, traversal, UNC injection prevention
- Error capture opt-in (uncaught errors and rejections only), request bodies never captured
- Host debug log capped at 10 MB (rotated to `.1`), records command names, not parameters, plus the working directory at start and the session ID and first 50 characters of a focus-loop prompt. The extension console prints command names and request IDs, not message contents; `DEBUG_LOG_HOST_MESSAGES` in `extension/background.js` must stay `false`
- Screenshot `savePath` confined to temp/working directories with a matching extension, written 0600 without following symlinks
- Auth token comparison via `crypto.timingSafeEqual()`; never pass the token in argv (the stop hook hands it to `jq` through the environment)
- `firefox_upload_file` reads only regular, non-hidden files inside the temp directory, the working directory (not home or `/`) and `CLAUDEZILLA_UPLOAD_DIRS`, checked as real paths (`mcp/upload-files.js`)
- `firefox_evaluate`, `firefox_attach_tab` and `firefox_upload_file` are not pre-approved: they are absent from `install/claude-permissions.json`, and setup replaces an old `mcp__claudezilla__*` entry with the tool list. It removes a `firefox_attach_tab` entry only when no helper was installed before (never with `--dev`); later runs keep the user's choice
- `runtime.onMessage` is whitelisted per sender: a content script may only send `openPopup`, the extension's own pages (popup, welcome page) only `checkHelper`, `getLoopState` and `stopLoop`
- Explicit CSP in manifest: `script-src 'self'; object-src 'self'`
- `quitBrowser` is refused unless `CLAUDEZILLA_ALLOW_QUIT=1` is in the browser's environment (the host inherits it from Firefox, never from the socket client); no MCP tool exposes it

### Supply Chain Hardening (v0.6.4)

- `ignore-scripts=true` in `.npmrc` (root, `mcp/`, `worker/`) — blocks postinstall hook attacks
- All direct dependency versions pinned to exact (no `^`/`~` ranges)
- pnpm with strict dependency isolation for development and CI (root, `mcp/`, `worker/`); the npm package contains the dependencies from `mcp/package-lock.json`, installed with `npm ci --ignore-scripts`
- When `mcp/pnpm-lock.yaml` changes, regenerate the npm lockfile from nothing: `cd mcp && rm package-lock.json && npm install --package-lock-only --ignore-scripts`. Without the `rm`, npm keeps the old transitive versions, vulnerable ones included. Then run `npm audit --package-lock-only`
- GitHub Actions SHA-pinned (no mutable tags)
- All CI workflows have explicit `permissions:` blocks
- Bot-detection in `dep-audit.yml` flags Dependabot/Renovate PRs
- The npm package has no install scripts, and its build fails if an included package has one or a `binding.gyp`
- Lockfiles committed: pnpm for root, `mcp/`, `host/` and `worker/`, plus npm for `mcp/`

See [SECURITY.md](../../../SECURITY.md) for full security model.

