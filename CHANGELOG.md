# CLZ002 Changelog

**Project:** Claudezilla
**Current Version:** 0.7.9

## v0.7.9 (2026-12-27)

**One command to install and update, a welcome page after install, and an update notice.**

Firefox updates the add-on by itself. Entries marked *(updated helper)* also need the new helper: run
`npx -y claudezilla@latest setup`, then restart Firefox and your agent sessions.

### Features

- **One-command setup** — `npx -y claudezilla@latest setup` installs and updates the helper on macOS,
  Linux and Windows and connects every agent it finds. It needs Node.js 18.17 or newer, but no clone and
  no `jq` (the focus-loop plugin still needs both). Setup never runs by itself. `status` checks the
  installation without changing it, and `uninstall` removes it.
- **More agents set up for you** — setup registers Claudezilla with Codex, Antigravity, Pi (0.99 or
  newer) and Mercury, as well as Claude Code and OMP. For Hermes Agent it prints the settings to add. If
  an agent could not be connected, setup names it and says what to do.
- **Moving from a clone** — run the same command once. It moves the Firefox registration and your agents
  to the new helper folder and keeps your own settings for the claudezilla server. Where it cannot change
  an entry safely, it prints the new values. It then names the old clone and what still uses it, such as
  a linked focus-loop plugin.
- **All agents on Windows** — setup covers the same agents there. The old Windows installer set up Claude
  Code only.
- **Welcome page after install** — it opens once when you install the add-on, shows the setup command
  with a copy button, and changes to "Connected" when the helper answers.
- **Popup states** — the popup says whether the helper is connected, out of date, not set up or not
  reachable, and what to do.
- **Update notice** *(updated helper)* — when the helper is older than the add-on, the agent is told
  once per session and can pass the command on to you. `firefox_diagnose` reports it too. The popup
  notice works with older helpers as well.

### Fixes & Security

- The focus loop section in the popup works: it shows the active loop, and Stop Loop ends that loop.
  *(updated helper)*
- The helper answers a request from the add-on that it does not know with an error. It used to stay silent,
  so the add-on waited until the request timed out. *(updated helper)*
- An address with a port that Firefox blocks fails at once with `LOAD_REFUSED` and a hint to use another
  port, instead of waiting for the page.
- `file:` URLs and `about:` pages other than `about:blank` fail with an error that says why and, for
  files, how to serve them over `http://localhost`. Firefox does not let extensions open them.
- The focus glow is hidden while a sticky header, a dialog or another fixed layer covers its element. It
  used to show on top of the layer.
- The focus glow is visible on elements inside modal dialogs, popovers and fullscreen elements. It used to
  be hidden behind them.
- The extension console no longer prints page content, typed text or other message contents.
- The add-on's welcome and support pages no longer load fonts from Google.
- Without a helper, the add-on waits longer between connection attempts, up to 30 s, and keeps trying.
  It used to try every second.

### Breaking Changes

- The install scripts for macOS, Linux and Windows, the Windows uninstall script and
  `install/omp-doctor.sh` are removed. Use `setup`, `uninstall` and `status`.
- The headless Firefox profile for Linux has its own script, `install/linux-headless.sh`, which runs
  from a clone.
- The first setup removes `mcp__claudezilla__firefox_attach_tab` from Claude Code's allow-list, also if you
  added it by hand. Add it again after that to skip the prompt; later updates keep it.
- Contributors register a checkout with `node setup/cli.mjs setup --dev`.

## v0.7.8 (2026-12-27)

**Rich-text typing (PR #55), host and tab-pool hardening, per-profile OMP registration.**

### Community Contributions

- **Rich Text in `firefox_type` (PR #55, @lzamouth)** — typing into a `contenteditable` editor keeps
  paragraphs and line breaks, and the new `html` parameter keeps bold, links, lists, quotes and
  headings. `html` is rebuilt from an element allow-list before it is inserted (see SECURITY.md §13).

### Features

- **Per-profile OMP registration** — `install_omp()` (macOS and Linux) now registers the Claudezilla
  MCP server in the default OMP profile (`~/.omp/agent/mcp.json`) *and* every named profile
  (`~/.omp/profiles/*/agent/mcp.json`). OMP resolves MCP servers per profile, so named profiles
  (boot, kelk, bones, coda, …) previously never saw Claudezilla. A new `--profile <name>` flag
  limits registration to a single profile. Existing `mcpServers` entries are preserved and reruns
  are idempotent.
- **`install/omp-doctor.sh`** — standalone check-only command: lists each OMP profile as
  registered or missing and validates the Firefox native messaging manifest at the correct
  per-OS path (macOS `~/Library/Application Support/Mozilla/NativeMessagingHosts/claudezilla.json`,
  Linux `~/.mozilla/native-messaging-hosts/claudezilla.json`). `--strict` exits nonzero when
  anything is missing. Both installers end with the same check.

### Fixes & Security

- The host skips an oversized (over 10 MB) or malformed reply from the extension and fails only the
  request it answered, instead of exiting for every agent.
- Tabs left untracked by a background restart are unowned, so any agent can close them; they used to
  hold their pool slots for good. The pool-full error lists them as `unownedTabIds`.
- `firefox_attach_tab` is no longer pre-approved: Claude Code asks before an agent drives one of your
  own tabs.
- `firefox_type` drops scripts, event handlers and unsafe links from `html`.
- The focus-loop stop hook no longer passes the host's auth token on a command line.
- `firefox_list_all_tabs` redacts sensitive query values in URLs.
- The extension accepts internal messages only from a per-sender list; unused actions are removed.
- The welcome page opens once, not on every popup open.
- `firefox_get_console` captures uncaught errors and unhandled rejections only, as documented; the
  extension no longer wraps `console`.
- Ownership errors shorten agent IDs.
- `firefox_detach_tab` is owner-checked, and a client without an agent ID can no longer close a
  window shared by two or more agents.
- A call made while the host is still starting waits up to 1 s for its auth token.
- `firefox_diagnose` and `firefox_activate` give up on an unresponsive extension after 5 s per check
  instead of 150 s.
- `*.example.com` in `allowedDomains` matches every subdomain depth, not only the first.
- The installers run `npm ci` against a committed `mcp/package-lock.json`. Transitive dependencies
  with advisories (`cross-spawn`, `zod`, `hono`) are updated.
- The focus glow fits its element: the same 4 px on every side, with matching corners. It was 6 px too
  large at the right and bottom, and pages with a positioned `body`, an inner scroller, a late layout
  change or their own `div` rules moved it off the element. It now follows the element while shown.
- The focus glow fades in and out; it used to appear and vanish at once. It no longer makes a page
  scroll sideways, and screenshots no longer show it.
- Page CSS can no longer frame or move the watermark badge. Its artwork is unchanged.
- The focus glow stays on its element on pages that set CSS `zoom` on `<html>`.
- `firefox_navigate` and `firefox_create_window` answer once the page has loaded (waiting at most
  10 s, and never past the call's `timeout`), so the next command no longer fails with
  `RESTRICTED_PAGE` or `CONTENT_SCRIPT_UNAVAILABLE`.
- Agents that open their first tab at the same moment now share one window; the others used to be
  left behind, untracked.
- `firefox_screenshot` no longer fails with "Screenshot race", or stalls for several seconds, when
  another agent selects a tab while it is capturing.
- Tool descriptions state that `firefox_press_key` events are synthetic (Enter does not submit a
  form) and that `firefox_evaluate` runs in the extension's isolated context.
- The popup shows the version from the extension manifest.

### Breaking Changes

- `firefox_attach_tab` prompts for approval in Claude Code. The installers remove the allow-list entry
  that earlier releases wrote; add `mcp__claudezilla__firefox_attach_tab` back by hand to skip the
  prompt.
- `firefox_get_console` has no `level` parameter: every entry is an error.
- `firefox_detach_tab` fails for a tab that another agent attached.
- `firefox_type` `html` is reduced to the allow-list: p, br, b/strong, i/em, u, s/strike/del, a, ul,
  ol, li, blockquote, h1-h6, pre, code.
- The installers use `npm ci`, which replaces `mcp/node_modules`.

## v0.7.7 (2026-11-05)

**Vetted community PRs #40–#49, element refs and `firefox_find`, vision-sized screenshots, full tool catalog by default (PR #50; fixes #47).**

### Community Contributions

- **`npm test` Finds the Suite on Node 22+ (PR #41, @andrei-rizoiu)** — bare `node --test`.
- **`CLAUDEZILLA_AUTOSTART_CMD` Is Not Triggered by Listing Tools (PR #43, @andrei-rizoiu)** — a
  `tools/list` probe no longer starts the browser. The `autostart: false` option it added is reused
  by the shutdown goodbye below.
- **Driven Tab Stays Selected in a Dedicated Window (PR #44, @andrei-rizoiu)** — the fixed 150 ms
  wait after selecting a pool tab is now a capped wait for the page to report visible.
- **`quitBrowser` (PR #45, @andrei-rizoiu)** — clean shutdown of an agent-only browser; off by
  default, CLI only, advertised as the `quit-browser` feature.
- **Dependency Audit on Fork PRs (PR #46, @andrei-rizoiu)** — no `pull_request_target`.
- **Goodbye Loop on Client Exit (PR #48, @braklo; fixes #47)** — the server exits once the client
  goes away. Goodbye now never starts Firefox, is bounded to 2 s, and a 3 s backstop forces exit.
- **Debug Log Cap (PR #49, @braklo)** — the host debug log is size-capped; extension replies are
  logged without stringifying the payload.
- **proxy-addr CVE-2026-90711 (PR #40, @anupamme — superseded)** — the code path is unreachable
  (the stdio server never uses express), but the `mcp/` lockfile was stale (SDK 1.29.0 against a
  pinned 1.32.1). It is refreshed and resolves proxy-addr 2.0.8 without a permanent override.
- **Navigate Gate (PR #42, @andrei-rizoiu — superseded)** — the root cause is fixed instead:
  `firefox_navigate` never creates a window, so the "disabled in private windows" gate and the
  `canNavigate` probe are gone (see SECURITY.md §5).

### Features

- **Element refs** — `firefox_get_accessibility_snapshot` returns a compact text tree with
  `[ref_N]` handles; `firefox_click`, `firefox_type`, `firefox_scroll`, `firefox_press_key`,
  `firefox_get_element`, `firefox_get_content` accept `ref`. A stale ref fails with a re-read hint.
- **`firefox_find`** — find elements by visible text or accessible name, with landmark context.
- **Vision-sized screenshots** — long edge capped at `maxEdge` (default 1568, up to 2576), `region`
  zoom, and `width`/`height`/`cssScale` reported before the image. `CLAUDEZILLA_SCREENSHOT_FILES=1`
  also writes each screenshot without an explicit `savePath` to a private temp directory for
  harnesses without inline images.
- **Full catalog by default** — tools are annotated (`readOnlyHint`, `destructiveHint`,
  `openWorldHint`), titled, and the server sends `instructions`. Lazy loading is opt-in
  (`--tools lazy` / `CLAUDEZILLA_TOOL_MODE=lazy`). Results are compact JSON; text bodies follow a
  one-line header.
- **Portable `claudezilla-browser` Agent Skill** and installer updates for omp, Pi, Hermes Agent and
  Mercury.

### Fixes & Security

- The popup no longer erases `privateMode` when saving settings.
- `firefox_wait_for` forwards its `timeout` to the page instead of overwriting it.
- `*.example.com` no longer matches `evilexample.com`.
- `savePath` is confined to the temp and working directories, needs a matching extension, and is
  written 0600 without following symlinks (macOS/Linux).
- Calls without `tabId` target the agent's own current tab, not the extension's global active tab.
- `firefox_scroll` defaults to `instant` and reports the position after a smooth scroll settles.
- The focus-loop stop hook authenticates and honours `CLAUDEZILLA_IPC_DIR`.
- The extension's `CLI command:` log line no longer prints command parameters (typed text,
  passwords), and the host log records command names only (plus the first 50 characters of a
  focus-loop prompt). Known gap: the extension console (about:debugging inspector) still shows raw
  host messages, parameters included.
- A ref carries a random per-page prefix (`ref_a1b2_12`), so a ref from a previous page is reported
  as stale instead of matching an unrelated element. `firefox_find` matches full accessible names,
  and snapshots and find see through `display: contents` wrappers.
- `firefox_navigate` without `tabId` verifies ownership of the session tab, like an explicit `tabId`.
- `firefox_screenshot` is no longer annotated `readOnlyHint` (it can write files); `--tools all` wins
  over `CLAUDEZILLA_TOOL_MODE=lazy`. The installers no longer nest the skill link inside a copied
  skill directory.

### Breaking Changes

- `firefox_screenshot` `purpose` and `scale` are removed (use `maxEdge` / `region`).
- Every tool is listed by default; `firefox_activate` exists only in lazy mode. `--all-tools` is
  ignored.
- Annotated screenshot labels are `{ref, role, text}` (no `selector`).
- `firefox_get_content` returns visible text (`innerText`), 20,000 characters per call.
- `firefox_scroll` defaults to `behavior: instant`.
- `savePath` is restricted as above.

## v0.7.2 (2026-10-19)

**Bounded frame waits, adopted-window politeness, correct MCP registration — community PRs #26, #27, #28, #29, #30, plus issues #24 and #31.**

### Community Contributions

- **Bounded Animation-Frame Waits (PR #26, @andrei-rizoiu)** — `firefox_click` and
  `firefox_wait_for` settle in an unpainted tab (background tab, minimised window, another
  Wayland workspace) instead of hanging until the host timeout. New `nextFrame()` bounds
  every animation-frame wait; regression tests cover `smartQuerySelector`,
  `checkPageReadiness` and `waitForStableRect`.
- **An Adopted Window Is Never Taken Over (PR #27, @andrei-rizoiu)** — agent tabs are
  created inactive in a user window, and `firefox_screenshot` captures the agent's tab
  instead of the user's visible page.
- **`CLAUDEZILLA_IPC_DIR` (PR #28, @andrei-rizoiu)** — POSIX-only override that isolates
  the socket, auth token and debug log, so a visible profile and a headless profile can
  run side by side without one taking over the other's socket.
- **On-Demand Browser Start (PR #29, @andrei-rizoiu)** — `CLAUDEZILLA_AUTOSTART_CMD`
  starts the browser when the host is not reachable. The command is an argv vector run
  without a shell, the readiness check is a connection attempt (so it works with the
  Windows named pipe), concurrent calls share one launch, and a failed start is throttled
  instead of respawning on every call.
- **MCP Registration via `claude mcp add` (PR #30 by @flo-dhalluin — Florent D'halluin,
  commits as @flo-netheos; fixes #24)** — the
  installers register the server where Claude Code reads it (`~/.claude.json`), and the
  Windows installer writes its JSON without a BOM.

### Fixes & Improvements

- **The Screenshot Path Captures the Agent's Tab (PR #27, @andrei-rizoiu; found in the v0.7.2 review)** — in an
  adopted (user) window the capture returned the user's visible page: the path compared
  the target against Claudezilla's own `activeTabId` instead of the browser's selected
  tab, then captured the window. It now captures the requested tab directly.
- **`firefox_evaluate` Is No Longer Auto-Allowed (#24, reported by @AdamWiley46)** — the
  blanket `mcp__claudezilla__*` permission is replaced by an explicit tool list, so
  `firefox_evaluate` stays behind the extension's own opt-in.
- **Configurable Idle-Agent Cleanup (#31, reported by @AdamWiley46)** —
  `CLAUDEZILLA_AGENT_TIMEOUT_MS=0` now disables the idle-agent reaper entirely.
- **Dependency Advisory in the Shipped MCP SDK** — `@modelcontextprotocol/sdk` pinned at
  1.32.1, past GHSA-6qxp-vccf-f47h; the dependency-audit gate now blocks on
  runtime-dependency findings and reports dev-only findings as advisories.

### Maintenance

- Version `0.7.1` → `0.7.2` across `package.json`, `host/package.json`, `mcp/package.json`,
  `extension/manifest.json`, `extension/popup/popup.html`, `CLAUDE.md`, `README.md`,
  `website/extension.html`, `website/changelog.html`.
- Regression suite `tests/` — 75 tests, 0 failures.
- Web extension artifact built at `web-ext-artifacts/claudezilla-0.7.2.zip`.

### References

- [[CLZ030 v0.7.2 Release Plan and PR Review]]
- [[CLZ031 Security Review Notes — Keyboard-Logger Permission Surface]]

## v0.7.1 (2026-10-08)

**Pointer-sequence clicks, IPC hang fix, evaluate race fix — community PRs #22, #23, #25.**

Post-0.7.0 release incorporating community fixes that landed on `main` after the
0.7.0 AMO upload (2026-09-09), plus the full multi-harness codebase finally pushed
to GitHub with this release.

### Community Contributions

- **Full Pointer/Mouse Sequence in `firefox_click` (PR #25, @braklo, fixes #9)** — New
  `extension/pointer-click.js` dispatches the real 11-event sequence
  (pointerover → pointerenter → mouseover → mouseenter → pointermove → mousemove →
  pointerdown → mousedown → focus → pointerup → mouseup → click) at the element centre
  with stable-rect scroll polling and `obscuredBy` overlay reporting. Div-based and
  Blazor-style controls that listen for pointer/mouse events now respond; result reports
  `trusted: false` (synthetic events are never trusted). Regression suite
  `tests/pointer-click.test.mjs`.
- **MCP Requests Settle When the Host Closes the Socket (PR #23, @andrei-rizoiu)** — New
  `mcp/socket-request.js` replaces the inline socket state machine in `mcp/server.js`;
  an unanswered host close now rejects with `HOST_CLOSED` instead of hanging forever, and
  the host raises its idle socket timeout to `commandTimeoutMs + 5s` so long commands are
  no longer killed at 60 s. Regression suites `tests/mcp-socket-request.test.mjs`,
  `tests/ipc.test.mjs`.
- **Evaluate Settings Race (PR #22, @axiomvx-source) and Agent Timeout Override
  (PR #21, @braklo)** — code shipped in AMO 0.7.0; their pull requests are merged to
  GitHub with this release.

### Maintenance

- Version `0.7.0` → `0.7.1` across `package.json`, `host/package.json`, `mcp/package.json`,
  `extension/manifest.json`, `extension/popup/popup.html`, `CLAUDE.md`, `README.md`,
  `website/extension.html`, `website/changelog.html`.
- Annotated tag `v0.7.0` added retroactively on release commit `7f6a841` (AMO 0.7.0 was
  published 2026-09-09 from unpushed git state; tags previously stopped at v0.6.9).
- Website social-card and og-image refresh.
- Web extension artifact built at `web-ext-artifacts/claudezilla-0.7.1.zip`.

### References

- [[CLZ027 v0.7.1 Release Reference]]

## v0.7.0 (2026-09-09)

**The Multi-Harness Release — Oh My Pi, Hermes, and Pi support, eager tool catalog, PR #22 evaluate race fix.**

Expanded Claudezilla into a harness-neutral browser automation engine supporting Oh My Pi (OMP), Hermes Agent, and Pi Agent alongside Claude Code. Merged community PR #22 fixing an async settings race on `firefox_evaluate`, resolved Issue #19 page state parameter forwarding and truncation metadata contracts, and added configurable idle agent timeouts.

### Multi-Harness Architecture

- **Eager Tool Discovery Policy** — Added `--all-tools` CLI argument and `CLAUDEZILLA_TOOL_MODE=all` environment variable. Eagerly exposes the full browser automation tool catalog on startup for harnesses that query tools once during initialization (Oh My Pi, Hermes Agent, Pi Agent). Claude Code continues using lazy activation by default via `firefox_activate` to preserve session context token efficiency.
- **Neutral Session Resolution** — MCP server and native host generalize session scoping for focus loops. Evaluates candidate session IDs in priority order: `--resume <id>` (Claude Code resume compatibility), `--session-id <id>`, `CLAUDEZILLA_SESSION_ID`, `OMP_SESSION_ID`, `PI_SESSION_ID`, `HERMES_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, falling back to `__default__`.
- **Multi-Harness Installers** — `install/install-macos.sh` and `install/install-linux.sh` accept `--target <claude|omp|hermes|pi|all>`. Configures `~/.omp/mcp.json` with `--all-tools` and a 120s timeout, provides configuration blueprints for Hermes Agent (`mcp_servers`) and Pi Agent (`mcpServers`), and performs non-destructive configuration merges via `jq`.

### Community Contributions & Fixes

- **Evaluate Settings Load Race (PR #22)** — Merged PR #22 from `@axiomvx-source`. In `extension/content.js`, `evaluate()` now awaits a memoized `ensureSettingsLoaded()` promise before checking `settings.allowEvaluate`, eliminating intermittent "firefox_evaluate is disabled" errors when browser storage reads race the tab's first command. Added dedicated VM regression test suite in `tests/content-evaluate-settings.test.mjs`.
- **Page State Parameter Forwarding & Truncation Metadata (#19)** — `extension/background.js` now forwards user-supplied count parameters (`maxHeadings`, `maxLinks`, `maxButtons`, `maxInputs`, `maxImages`) in `getPageState` instead of discarding them with an empty object `{}`. `extension/content.js` adds explicit `truncated: true` flags and `rawLength` metadata on all length-capped strings while keeping password inputs strictly masked as `'***'`. Added regression test suite in `tests/page-state-forwarding.test.mjs`.
- **Configurable Agent Timeout Override (PR #21, #20)** — `mcp/server.js` reads `CLAUDEZILLA_AGENT_TIMEOUT_MS` env variable to override the default 10-minute (600,000 ms) idle agent reaper threshold, supporting human-in-the-loop workflows where tabs are edited between agent turns.
- **Background Cleanup Comment** — Corrected stale "two minutes" comment in `extension/background.js` `cleanupOrphanedTabs` to 10 minutes.

### Maintenance

- Version `0.6.9` → `0.7.0` across `package.json`, `host/package.json`, `mcp/package.json`, `extension/manifest.json`, `extension/popup/popup.html`, `CLAUDE.md`, `README.md`, `website/changelog.html`, and `website/extension.html`.
- Web extension artifact built at `web-ext-artifacts/claudezilla-0.7.0.zip`.

### References

- [[CLZ025 Community Review Findings for v0.7.0 Planning]]
- [[CLZ026 v0.7.0 Multi-Harness Release Reference]]

## v0.6.9 (2026-08-07)

**Community contributions — tab attach, window persistence, screenshot save-to-disk.**

Four community/owner pull requests reviewed and merged after a manual diff-level security pass (this repo has no CI; see CLZ023 for the full review). One competing PR was evaluated and declined in favor of a safer alternative already in this release.

**Version note:** developed and tested as 0.6.7; republished as 0.6.9 to resolve an AMO version-numbering conflict prior to submission. No functional difference from 0.6.7 beyond the popup layout fix below — 0.6.8 was never released.

### Popup UI fix

- **Popup no longer scrolls** — The "Reuse current window" toggle (added below) initially shipped as its own titled section, pushing total popup content past Firefox's popup panel height cap and forcing a vertical scrollbar with the support footer clipped below the fold. Folded the toggle into the existing Performance section and explicitly suppressed `overflow` on `html`/`body` (Firefox was reserving scrollbar space even where content fit). All sections, including the support footer, are now fully visible with no scroll.

### New Features

- **`firefox_screenshot` `savePath` option** — Optional `savePath` parameter writes the captured screenshot to disk at an absolute path, returning `{ savedPath }` alongside the inline image. Validated entirely at the MCP layer (null-byte rejection, path traversal rejection, `.jpg`/`.jpeg`/`.png` extension allowlist) and never forwarded to the extension. Ported from a contributor fork (credit: @mtxr). (#8)
- **Attach existing tabs in place** — Three new MCP tools, `firefox_list_all_tabs`, `firefox_attach_tab`, `firefox_detach_tab`, let an agent explicitly request control of a tab the user already has open instead of always spawning a new agent-owned tab. Implemented as a separate `attachedTabs` tracking map (distinct from the managed tab pool), persisted across background restarts, with dead-tab and managed-pool-collision cleanup on restore. Reaching this capability requires an explicit, agent-initiated `firefox_attach_tab(tabId)` call following a `firefox_list_all_tabs` discovery step. (#14, contributed by @sinkr)
- **"Reuse current window" popup toggle** — `firefox_create_window` now defaults to attaching the agent's tab to the user's currently-focused window instead of always spawning a dedicated Claudezilla window (bundled in #14). Previously an undocumented `storage.local.adoptCurrentWindow` flag with no UI; now a visible toggle in the popup's new **Window** section (on by default, matching prior behavior).

### Fixes

- **Screenshot mutex permanently wedging after a failure** — After any single `firefox_screenshot` failure, the internal `screenshotLock` serialization chain remained permanently rejected, causing every subsequent screenshot in the session to fail with a stale "Tab session lost" error until the extension was reloaded. Root cause: the mutex chain's `.catch` handler re-threw, leaving that link of the chain itself rejected; since `screenshotLock.then(body)` only runs on fulfillment, a rejected chain silently skipped every future request's body. Fix swallows the error on the internal lock-chain copy only — the caller still gets the real error via the separately-awaited `screenshotPromise`. (#11, closes #10, contributed by @Vadiml1024)
- **Claudezilla windows accumulating across background restarts** — `claudezillaWindow` tracking previously lived only in background-script memory, so any background restart (browser restart, extension update, MV2 event-page suspension) wiped the tracker while the real browser window survived; the next `createWindow` call then spawned a sibling window instead of reusing it. Window/tab state is now persisted to `storage.local` after every command (success and error paths) and on removal events; on startup, the surviving window is adopted from storage and validated, and any leftover duplicate Claudezilla windows are swept — conservatively, only when every tab in the window belongs to the tracked "Claudezilla" tab group. (#13, contributed by @sinkr)

### Declined

- **Drag-to-attach (PR #12)** — A second contributor PR proposed the same "attach an existing tab" capability via `tabs.onAttached`/`onDetached` listeners triggered by a raw drag-and-drop gesture. Evaluated alongside #14: both reuse the same underlying mechanism to make a tab fully drivable by any connected agent (including arbitrary JS via `evaluate`), but #12's trigger was an unconfirmed human gesture (any tab dragged in, intentionally or not, becomes immediately automatable) versus #14's explicit, agent-initiated `firefox_attach_tab` call. Declined in favor of #14's stronger trust boundary; closed with a comment crediting @Vadiml1024 and explaining the decision.

### Bumps

- Version `0.6.6` → `0.6.9` across `package.json`, `host/package.json`, `mcp/package.json`, `extension/manifest.json`, `extension/popup/popup.html`, `CLAUDE.md`, `README.md` badge, `website/extension.html` hero tagline. Plugin manifest unchanged (independent semver, still 0.2.0).

### References

- [1] `docs/clz/CLZ023 v0.6.7 Community Contributions Review.md` — full pre-merge review, security analysis, and merge-order rationale for all 5 PRs.
- [2] `docs/clz/CLZ024 v0.6.7 Release Reference.md` — post-merge audit findings and file-level change summary.

## v0.6.6 (2026-06-15)

**Stability, security, and AMO compliance — no new MCP tools.**

Maintenance release closing a backlog of stability bugs, AMO lint warnings, and worker/website misconfiguration that had accumulated since v0.6.5. No behavior change for normal MCP usage; donors hit a corrected redirect; AMO reviewers see explicit opt-in gates instead of bare `eval` patterns.

### Stability

- **Timer-leak fixes** — Per-request `setTimeout` handles in `host/index.js`, `mcp/server.js`, and `extension/background.js` are now tracked in parallel Maps and cleared on response routing, socket close, and timeout fire. Long-lived sessions no longer accumulate retained timers.
- **Shutdown races plugged** — `mcp/server.js` cleanup interval is now `unref()`'d, fire-and-forget `setTimeout(handleConsent, 600)` after navigate is tracked and cleared on shutdown, and `clearInterval` precedes `await sendGoodbye` so the cleanup loop can't race the goodbye round-trip.
- **`unhandledRejection` no longer kills the server** — `mcp/server.js` previously called `process.exit(1)` on any unhandled promise rejection, ending the session if a single tool path missed a `.catch()`. Now logs and continues (Node pre-v15 behavior).
- **Inbound framing cap lowered** — `host/protocol.js` previously allowed up to 4 GB per message (native-messaging maximum). Capped at 10 MB to match `MAX_BUFFER_SIZE` on the MCP side, preventing buggy or hostile builds from forcing huge buffer pre-allocation.
- **Screenshot mutex race** — `extension/background.js` mutex holder is now assigned synchronously before the promise chain, eliminating the microtask-race window that could produce spurious `MUTEX_BUSY` rejections on concurrent screenshots.

### Security / AMO compliance

- **`firefox_evaluate` opt-in gate** — The MCP tool now requires `claudezilla.allowEvaluate = true` in `browser.storage.local` (toggled from the popup's new **Security** section). Disabled by default. Documented in `SECURITY.md` §12 for AMO reviewers; clears the `DANGEROUS_EVAL` lint warning's exploitability concern even though the denylist remains in place as defense-in-depth.
- **Watermark refactored to DOM construction** — `watermarkShadow.innerHTML = ...` replaced with `<style>.textContent = CSS` + `DOMParser` SVG import + `createElement` subtree. Clears the `UNSAFE_VAR_ASSIGNMENT` lint warning. No visual change.
- **Manifest hygiene** — `strict_min_version` bumped 91 → 140 (required by `tabs.group`/`tabGroups.update` and `data_collection_permissions`); `webRequestBlocking` permission dropped (no blocking listener was ever wired up); `content_scripts.all_frames` explicitly set to `false`.

### Worker / website

- **`/notify` D1 binding deferred with activation runbook** — `worker/wrangler.toml` previously shipped a placeholder D1 ID and a `boot.industries` `FRONTEND_URL` that redirected donors off-brand. Worker now points at `claudezilla.com`; the D1 binding for the deferred `claudezilla-emails` waitlist is commented out with a 5-step activation runbook for when it's ready.
- **Stripe webhook (min-viable)** — `POST /webhook` route added with HMAC-SHA256 signature verification (5-min replay window, multi-sig support, timing-safe hex comparison). Handles `checkout.session.completed`, idempotent via `stripe_event_id UNIQUE` constraint. `schema.sql` adds `donations` and `schema_version` tables; redundant `idx_email` dropped (the column was already `UNIQUE`).
- **Stripe API idempotency** — Checkout session creation now sends an `Idempotency-Key` header derived from the request body hash, so retries don't create duplicate sessions.
- **Pages deploy workflow** — `.github/workflows/pages-deploy.yml` added (SHA-pinned `cloudflare/wrangler-action`), `workflow_dispatch`-only for now. Unblocks future pushes once `CLOUDFLARE_API_TOKEN` is provisioned.
- **Marketing site SEO + headers** — Added favicon links, `robots.txt`, `sitemap.xml`, self-hosted Mozilla install badge (was loading from `blog.mozilla.org` — contradicted the zero-telemetry copy). `_headers` adds HSTS, CSP (`script-src 'self'`, `connect-src 'self' https://api.claudezilla.com`), Permissions-Policy, immutable cache headers for `/assets/*` and `/fonts/*`. Inline `<script>` extracted to `scripts/thanks-modal.js`.
- **Website changelog backfill** — Six release entries (v0.6.0 → v0.6.5) backfilled into `website/changelog.html`. Hero badge refreshed.

### Compatibility (Claude Code 2.1.139 → 2.1.176)

- **`--resume <sessionId>` parameter** — Claude Code 2.1.154+ passes the resumed session ID as a CLI arg to spawned stdio MCP servers (in addition to `CLAUDE_CODE_SESSION_ID` env). The MCP server now parses this at startup and prefers it over the env var so focus-loop buckets stay correlated across `/clear` and process restarts. Falls back to env var on older Claude Code versions.
- **New 2.1.x surfaces noted but out of scope for v0.6.6:** `post-session` hook (2.1.152), `MessageDisplay` hook (2.1.145), `SessionStart.reloadSkills` (2.1.141), `background_tasks`/`session_crons` fields in Stop hook input (2.1.152), `terminalSequence` hook output (2.1.141). The `effort.level` and `<promise>` stop-hook handling deferred from v0.6.5 remain deferred — they need design work, not a maintenance bump.

### Tooling

- **`engines` field** added to `host/package.json` and `mcp/package.json` (`node >=18.17`).
- **`host/.npmrc`** added with `ignore-scripts=true` for parity with root/mcp/worker (host had zero deps in v0.6.4 when the hardening landed, but now has lockfile + engines field and could grow deps).
- **Version centralization** — `host/index.js` and `mcp/server.js` now read version from their `package.json` via `import.meta.url`; `extension/background.js` reads from `browser.runtime.getManifest().version`. No more drift between hardcoded strings.
- **`web-ext` bumped 9.2.0 → 10.4.0.**
- **Test seed** — `tests/*.test.mjs` added with `node --test` coverage of `host/protocol.js` framing + `host/ipc.js` path validation. Run via `pnpm test`. No test framework dependency.
- **Dead code removed** — `mcp/task-detector.js` (248 LOC, no consumers), `sessions` Map + `SESSION_COLORS` in `extension/background.js`, unused `chmodSync` import in `host/index.js`, `extension/CLAUDE.md`/`host/CLAUDE.md`/`mcp/CLAUDE.md` placeholder files. `web-ext.config.js` updated to exclude these from packaged `.zip`.
- **Centralized switch hoist** — `extension/content.js` previously had three function declarations (`annotateElements`, `removeAnnotations`, `handleConsent`, ~270 LOC) declared inside a `runtime.onMessage` switch block between cases. Hoisted to module scope. Behavior-preserving (function decls hoist anyway) but breaks strict-mode parsers and would block MV3 module conversion.

### Docs

- `claudezilla-docs`: corrected orphan-timeout reference (`2 min` → `10 min`), `firefox_get_network_requests` → `firefox_get_network` typo, added Mode Awareness subsection to `firefox_set_private_mode`, added auto-fallback notes + `private` parameter row to `firefox_create_window`, font payload pruned (~464 KB savings).

### Bumps

- Version `0.6.5` → `0.6.6` across `package.json`, `host/package.json`, `mcp/package.json`, `extension/manifest.json`, `extension/popup/popup.html`, `CLAUDE.md`, `README.md` badge, `website/extension.html`. Plugin manifest unchanged (independent semver, still 0.2.0).

## v0.6.5 (2026-05-10)

**Claude Code compatibility — closes the gap with upstream changes 2.1.129 → 2.1.138.**

Compatibility and polish release. Claudezilla v0.6.4 predated ~6 weeks of Claude Code changes (most notably `CLAUDE_CODE_SESSION_ID` exposure to bash subprocesses, `--plugin-url` direct install, MCP-server-after-`/clear` reload behavior, and Stop hook lifecycle fixes). This release adapts to those changes without adding new MCP tools or surface area.

### Compatibility

- **Session-scoped loop state** — Loop state in the native host is now keyed by `CLAUDE_CODE_SESSION_ID` (Claude Code 2.1.132+). Concurrent Claude Code sessions on the same machine no longer collide on a single `/focus` loop. Sessions without an ID fall back to a single `__default__` bucket, preserving pre-v0.6.5 behavior. Affected files: `host/index.js` (Map-keyed `loopStates`), `mcp/server.js` (`getClaudeCodeSessionId()` helper, propagated to `firefox_start_loop`/`firefox_stop_loop`/`firefox_loop_status`), `plugin/hooks/stop-hook.sh` (forwards `sessionId` in socket commands).
- **Activation recovery on `/clear`** — When Claude Code reloads the MCP server after `/clear`, the gateway tool was previously the only thing visible, and the agent's first call to a known `firefox_*` tool would hard-fail with `ACTIVATION_REQUIRED`/`CATEGORY_REQUIRED`. The MCP server now auto-activates the matching category, emits `notifications/tools/list_changed`, and proceeds with the call transparently. No agent-visible behavior change beyond "things just work after `/clear`".
- **Stop hook hardening for 2.1.136+ lifecycle** — `plugin/hooks/stop-hook.sh` now bounds every socket round-trip with `nc -w 2`, validates JSON shape before parsing with `jq -e .`, and forwards the Claude Code session ID. The hook can no longer hang Claude Code's exit path on a stuck socket. The `decision` / `reason` / `systemMessage` JSON shape is unchanged (verified against Claude Code 2.1.138 hook spec).
- **Plugin marketplace metadata** — `plugin/.claude-plugin/plugin.json` bumped to v0.2.0 with `homepage`, `bugs`, and `license` fields populated for installation via Claude Code's `--plugin-url` flag (added in 2.1.129). Plugin README documents the install path.

### Bumps

- Version `0.6.4` → `0.6.5` across `package.json`, `host/package.json`, `mcp/package.json`, `extension/manifest.json`, popup surface (`extension/popup/popup.html`), `extension/background.js` `version` response, host `version` response, MCP `Server` constructor, `CLAUDE.md`, `README.md` badge.
- Plugin manifest version `0.1.0` → `0.2.0` (independent semver from Claudezilla).

### Out of Scope (deferred)

- Completion-promise detection (`<promise>TEXT</promise>`) in stop hook — TODO retained, will land in v0.6.6.
- `effort.level` adaptation in stop hook (Claude Code 2.1.133) — deferred to v0.6.6.
- New MCP tools or categories — out of scope for a compatibility release.

### References

- Claude Code CHANGELOG, "2.1.129–2.1.138," anthropics/claude-code GitHub.
- See `docs/clz/CLZ021 v0.6.5 Claude Code Compatibility.md` for detailed gap analysis.

## v0.6.4 (2026-03-31)

**Supply chain hardening — closes ignore-scripts gap, hardens auth, upgrades MCP SDK.**

Triggered by internal supply chain security audit. No indicators of compromise found, but the `ignore-scripts` gap left postinstall hooks enabled — the primary CanisterWorm attack vector. This release closes all identified gaps.

### Security Fixes

- **Block dependency lifecycle scripts** — Added `ignore-scripts=true` to root `.npmrc` and created per-workspace `.npmrc` files for `mcp/` and `worker/` (independent lockfiles don't inherit root config). Prevents postinstall hook execution — the primary TeamPCP/CanisterWorm attack vector.
- **Harden install scripts** — Added `--ignore-scripts` flag to `npm install` in `install-macos.sh`, `install-linux.sh`, and `windows-test.yml` CI workflow. User-facing install paths were previously unprotected.
- **Timing-safe auth comparison** — Replaced `!==` string comparison with `crypto.timingSafeEqual()` for socket auth token validation in native host (`host/index.js`).
- **Explicit Content Security Policy** — Added `content_security_policy` to `extension/manifest.json` (defense-in-depth over MV2 default).
- **Host lockfile** — Added `pnpm-lock.yaml` to `host/` to gate future dependency additions via lockfile review.

### Improvements

- **Graceful private mode handling** — `firefox_create_window` now auto-falls back to non-private mode when Firefox incognito permission isn't granted, instead of hard-failing. Response includes `isPrivate`, `privateFallback`, and `modeWarning` fields so agents always know the actual mode.
- **Per-window mode awareness** — `firefox_create_window` accepts optional `private` boolean. If the existing shared window's mode conflicts, returns a structured `MODE_MISMATCH` error. Omitting the param preserves backward-compatible behavior.
- **Mode detection at activation** — `firefox_activate` response now includes `privateWindowsAvailable` and `currentWindowMode` so agents know capabilities upfront.
- **New `getWindowMode` command** — lightweight query for current window state and private mode capability.

### Dependencies

- **Upgraded `@modelcontextprotocol/sdk`** from 1.25.2 to 1.29.0 — patches GHSA-345p-7cg4-v4c7 (cross-client data leak via shared server/transport). Claudezilla uses stdio transport (1:1 pipe), so was not exploitable in our architecture, but upgraded for hygiene.

## v0.6.3 (2026-03-27)

**Critical fix: native host fails to start on macOS (and Linux with non-standard node paths).**

### Bug Fixes

- **Native host PATH resolution** — Firefox (GUI app) doesn't inherit shell PATH, so `#!/usr/bin/env node` fails with exit 127 when Node.js is installed via Homebrew (`/opt/homebrew/bin`), nvm, or any non-system path. Installer now resolves the absolute node path at install time and writes a `host/run.sh` wrapper with `exec /absolute/path/to/node`. Affects both macOS and Linux installers.
- **Dead `browserAction.onClicked` listener** — Removed listener that never fires because `default_popup` is defined in the manifest. Reconnection already handled by `sendToHost()` calling `connect()` when `port` is null.

## v0.6.2 (2026-03-24)

**Socket path reliability + Windows native messaging — community contributions.**

### Bug Fixes

- **Socket path consistency on macOS** — `getSafeTempDir()` now falls back to `~/.claudezilla/` (mode 0700) between XDG_RUNTIME_DIR and tmpdir(). Fixes socket path mismatch when macOS assigns different per-process TMPDIR values to Firefox vs Claude Desktop.
- **CLI socket path** — `host/cli.js` now uses `getSocketPath()` and `getAuthTokenPath()` from ipc.js instead of hardcoded `/tmp/claudezilla.sock`.
- **Stop hook socket fallback** — `plugin/hooks/stop-hook.sh` now mirrors the full 3-tier fallback (XDG > ~/.claudezilla/ > TMPDIR) matching the Node.js ipc.js logic.
- **Windows native messaging** — Installer creates a `host.bat` wrapper instead of using the non-spec `args` manifest field. Fixes silent connection failure on Windows.

### Contributors

Thanks to community contributors for these fixes.

## v0.6.1 (2026-03-22)

**Linux support + reliability/security audit + lazy tool loading.**

**Lazy Tool Loading (MCP context optimization)**

- **`firefox_activate` gateway tool** — At session start, only this single tool (~50 tokens) is exposed instead of all 31 tools (~6,529 tokens). Call `firefox_activate()` to load the default `core` category, or `firefox_activate({ category: "..." })` for a specific subset.
- **Category system** — Tools organized into 8 categories: `core` (navigate/click/type/scroll/screenshot/page_state/tabs), `inspection` (content/element/wait/diff), `devtools` (console/network/evaluate/accessibility), `multiagent` (tab space management), `loop` (iterative dev), `config` (viewport/privacy/consent/window), `diagnose` (health check), `all` (everything).
- **`notifications/tools/list_changed`** — Server declares `listChanged: true` capability and emits the notification after activation, so Claude Code updates its tool list immediately without a round-trip.
- **Additive activation** — Calling `firefox_activate` multiple times with different categories accumulates tools (core + devtools, etc.).
- **Token savings** — ~6,400 tokens saved per session where browser automation isn't needed. Sessions using Claudezilla load tools on-demand.

- **Portable shebang** — `host/index.js` changed from `#!/opt/homebrew/bin/node` to `#!/usr/bin/env node`. Homebrew path doesn't exist on Linux; env-lookup works on all Unix-like systems.
- **MCP dependencies on Linux** — `install/install-linux.sh` now runs `npm install` in `mcp/` after manifest setup, matching the macOS installer. Prevents MCP crash on first launch.

### Features

**Consent Form Automation**

- **`firefox_handle_consent` MCP tool** — Automatically detects and dismisses common cookie/consent dialogs and GDPR overlays. Operates with a 4-pass detection strategy:
  - **Pass 1: CMP selectors** — Google consent.google.com (`#L2AGLb`), OneTrust (`#onetrust-accept-btn-handler`), Quantcast, Didomi, Cookiebot, and generic `[id*="accept"][id*="cookie"]` patterns
  - **Pass 2: Text matching** — Button text matching "I agree", "Accept all", "Allow all", "Consent", "Got it", etc. (rejects buttons containing "reject", "decline", "refuse")
  - **Pass 3: Shadow DOM traversal** — Scans shallow shadow roots on consent host elements (closed-mode roots gracefully skipped)
  - **Pass 4: ARIA dialog fallback** — `[role="dialog"]` and `[role="alertdialog"]` elements as final fallback
  - Returns `{ found, clicked, buttonText, method, elapsed }` so agents can verify success
  - 3-second default timeout prevents hanging on unresponsive pages
- **`handleConsent: true` config option** — Agents can enable automatic consent handling via `firefox_set_config({ handleConsent: true })`. After navigation, consent dismissal is triggered fire-and-forget with 800ms delay, allowing page to settle before scanning. Does not block navigation or error out if consent not found.
- **Known limitations:** TrustArc dialogs, closed Shadow DOM roots (inaccessible by design), pages with custom obfuscated consent mechanics

### Reliability & Security Audit (9 fix batches)

**MCP server (`mcp/server.js`)**

- **Socket listener cleanup** — `sendCommandOnce` now calls `socket.removeAllListeners()` + `socket.destroy()` on every resolve/reject path. Previously, `data`/`error`/`timeout`/`close` listeners accumulated over many commands causing FD leaks. Close handler now logs JSON parse failures instead of silently swallowing them.
- **Process robustness** — `cleanupOrphanedAgents` interval callback is now wrapped in try/catch with `.catch()` to prevent silent async crashes. Interval ID stored as `cleanupIntervalId` and cleared in `handleShutdown` to prevent races on exit. Added `process.on('unhandledRejection', ...)` handler to surface any missed rejections.
- **Domain pattern ReDoS prevention** — `checkDomainAllowed` now validates each domain pattern before constructing a regex: max 255 chars, only `[a-zA-Z0-9*.\-]` characters allowed. Pathological wildcard patterns previously could cause catastrophic backtracking.

**Host (`host/index.js`, `host/ipc.js`)**

- **Connection limit** — `server.maxConnections = 10` prevents FD exhaustion under DoS conditions.
- **Socket error cleanup** — Socket error handler now calls `socket.destroy()` after logging, preventing half-open connections from lingering.
- **Per-socket request tracking** — Each socket tracks its pending request IDs in a `Set`; on socket close, all associated entries are removed from `pendingCliRequests` to prevent memory leaks on abrupt disconnect.
- **Auth token hardening** — Auth check strengthened to `!authToken || typeof authToken !== 'string' || authToken !== SOCKET_AUTH_TOKEN` to guard against null/non-string bypass.
- **Command validation** — `command` field validated as a non-empty string before dispatch; invalid commands return a structured error JSON response instead of propagating `undefined` into handlers.
- **`icacls` command injection** (Windows) — `host/ipc.js` replaced `exec()` shell invocation with `execFile('icacls', [...args])` array form, eliminating shell interpretation of file paths containing quotes or special characters.

**Extension (`extension/background.js`, `extension/content.js`)**

- **Screenshot mutex finally block** — `screenshotMutexHolder = null` is now inside a `finally` block, ensuring the mutex is always released even if the screenshot throws. Previously a mid-flight exception would leave the mutex permanently held, blocking all subsequent screenshots.
- **`consoleCaptureEnabled` typo** — Renamed from `consoleCapureEnabled` (missing 't') across all 6 occurrences.
- **Focusglow style dedup** — `initFocusglow()` now checks for `#claudezilla-focusglow-styles` before injecting the `<style>` block, preventing style accumulation on repeated calls.

**Installers (`install/install-linux.sh`, `install/install-macos.sh`)**

- **npm pre-check** — Both installers now verify `npm` is available before running `npm install`, with a clear error message pointing to Node.js installation if missing.
- **XPI validation** (Linux) — Installer verifies XPI exists before attempting sideload copy; `cp` failure also exits with an error instead of continuing silently.
- **systemd journal output** (Linux) — Service `[Service]` block now includes `StandardInput=null`, `StandardOutput=journal`, `StandardError=journal` to prevent hangs on headless systems waiting for stdin.

## v0.6.0 (2026-03-06)

**Annotated screenshots, domain allowlists, smarter waiting, page state diffing.**

This release adds four new capabilities and a round of stability fixes from community feedback.

### Features

- **Annotated screenshots** — `firefox_screenshot` with `annotate: true` overlays numbered badges on every interactive element (buttons, links, inputs, form controls) using Shadow DOM isolation. The response includes a `labels` map keyed by badge number so agents can reference elements by number in follow-up commands (e.g., "click element 3"). Badges are injected, the screenshot is captured, and badges are removed in one atomic sequence — no visual artifacts persist on the page.

- **Domain allowlist** — Agents can restrict their own navigation to approved domains via `firefox_set_config({ allowedDomains: ["*.example.com", "docs.stripe.com"] })`. Supports exact matches and wildcard prefixes. Any `createWindow` or `navigate` call to an unapproved domain returns a `DOMAIN_BLOCKED` error with the rejected URL. Opt-in per agent — no global config changes, no impact on other agents in multi-agent setups.

- **Expanded waitFor** — `firefox_wait_for` now supports three modes:
  - `selector` — CSS selector (existing behavior)
  - `text` — Substring match on visible page text (`document.body.innerText`)
  - `url` — Glob match on `window.location.href` (useful for waiting on redirects or SPA navigation)
  - All modes respect the existing `timeout` and `pollInterval` parameters.

- **Page state diff** — `firefox_diff_page_state` takes two snapshots (from `firefox_get_page_state`) and returns structured diffs: added/removed/changed headings, links, buttons, and form fields. Runs entirely in the MCP server with no extension round-trip needed — useful for verifying that a click or form submission actually changed the page.

### Bug Fixes

- **Orphan tab timeout increased** — Changed from 2 minutes to 10 minutes. The previous threshold caused false positives during long-running operations (large page screenshots, complex waitFor chains), incorrectly cleaning up active agents' tabs.
- **`pressKey` error messages** — Invalid key names now return actionable errors listing the valid key (e.g., `"Unknown key 'enter' — did you mean 'Enter'?"`) instead of a generic type error.
- **`scroll` noEffect flag** — `firefox_scroll` response now includes `noEffect: true` when the viewport position didn't change after scrolling (already at top/bottom), letting agents detect when they've reached the end of a page.
- **Screenshot watermark hidden during capture** — The Claudezilla watermark and focus glow effects are now hidden during `captureVisibleTab` and restored after, eliminating visual artifacts in screenshots.
- **CONTENT_SCRIPT_ERROR false positives** — JSON, XML, PDF, and binary tabs no longer trigger content script injection errors. The extension now checks the tab's content type before attempting `sendMessage` and returns a descriptive `NON_HTML_TAB` error instead.
- **Network header stripping** — `getNetworkRequests` no longer includes raw request/response headers in the payload, reducing response size by ~60% for header-heavy pages.
- **Background scroll warning** — Suppressed harmless `scroll` event listener warning in the background script console.

### Updated

- Version bumped to 0.6.0 across extension manifest, host, MCP server, popup, and package.json
- Documentation site launched at [docs.claudezilla.com](https://docs.claudezilla.com)

---

## v0.5.9 (2026-03-04)

**Tab state bug fixes — eliminates stale-tab loops and session nukes.**

### Bug Fixes

- **`getSession()` no longer nukes window state on empty tabs** (CRITICAL) — When the last tab is externally closed, `getSession()` now throws `NO_TABS` without nulling `claudezillaWindow`. Previously, an empty tabs array caused `browser.tabs.get(undefined)` to throw, which wiped the entire session requiring a full extension reload.
- **`executeInTab()` now detects closed tabs** (SERIOUS) — When a tab is closed mid-operation, `browser.tabs.sendMessage()` throws "Receiving end does not exist". Previously this returned `CONTENT_SCRIPT_UNAVAILABLE` causing agents to retry forever. Now checks if the tab is still tracked; if not, throws `TAB_CLOSED` with actionable guidance.
- **Heartbeat refreshed before long operations** (MODERATE) — Heartbeat was only updated at command arrival. Long operations (screenshots, `waitFor`) could exceed the 120s orphan timeout during execution, causing the agent's tabs to be deleted mid-operation. Heartbeat now also refreshes immediately before `sendCommand()`.
- **`getSession()` catch-all scope narrowed** (MODERATE) — The single try/catch previously wrapped both `windows.get()` and `tabs.get()`, with both paths nulling `claudezillaWindow`. Now split into two scopes: window-level failure resets session state; tab-level failure throws `TAB_UNAVAILABLE` without destroying the window.

### Updated

- Version bumped to 0.5.9 across extension, host, MCP server, and popup

---

## v0.5.8 (2026-02-28)

**Community-reported install and runtime fixes.**

### Bug Fixes

- **macOS native host path** — Fixed wrong directory for Firefox native messaging manifest
  - Was: `~/.mozilla/native-messaging-hosts/` (Linux path)
  - Now: `~/Library/Application Support/Mozilla/NativeMessagingHosts/` (correct macOS path)
  - Resolves "No such native application" error on fresh macOS installs
- **MCP dependencies missing after fresh clone** — `install-macos.sh` now runs `npm install` in `mcp/`
  - Fresh `git clone` no longer requires a manual `npm install` step
  - Install is idempotent (safe to re-run on existing installs)
- **`tabId` string coercion** — All tab-targeting tools now normalize `tabId` to `Number()`
  - Affects 12 cases: `getContent`, `click`, `type`, `scroll`, `waitFor`, `evaluate`, `getElementInfo`, `getPageState`, `getAccessibilitySnapshot`, `pressKey`, `getConsoleLogs`, `getNetworkRequests`
  - Also fixes `navigate` case
  - Resolves `"Incorrect argument types"` when MCP passes `tabId` as a JSON string
  - Consistent with existing `closeTab` and `screenshot` coercion pattern

### Updated

- Version bumped to 0.5.8 across extension, MCP server, and popup

---

## v0.5.7 (2026-02-08)

**Critical bug fixes + timeout flexibility.**

### Bug Fixes

- **Screenshot error propagation** - Errors during capture now properly propagate to Claude
  - Fixed `.catch(() => {})` silently swallowing screenshot chain errors
  - Screenshot failures include full error context for debugging
  - Subsequent screenshots still function correctly after failures
- **Slot reservation race condition** - Atomic reservation consumption prevents double-claims
  - Reservation deleted immediately before agent proceeds to create tab
  - Defensive logging tracks reservation expiry timing
- **Message ID overflow protection** - Replaced numeric `++messageId` with `crypto.randomUUID()`
  - Eliminates theoretical collision after 2^53 requests
  - Consistent with host/index.js UUID usage

### Features

- **Per-operation timeouts** - Tools can now specify custom timeout values
  - Optional `timeout` parameter added to all tool schemas (except `firefox_diagnose`)
  - Default remains 150s for backward compatibility
  - Range: 5s to 300s (5 minutes)
  - Timeout propagates through MCP server → host → extension pipeline
- **Improved timeout errors** - Timeout messages now include operation name and duration
  - Example: `Request timed out after 150000ms (command: screenshot)`
  - Host and extension both provide contextual error messages

### Updated

- Version bumped to 0.5.7 across all components (extension, host, MCP server)

---

## v0.5.6 (2026-01-26)

**Autonomous installation + timeout fixes + expanded tab pool.**

### Features

- **Autonomous permissions** - Installers now configure Claude Code settings automatically
  - Adds `mcp__claudezilla__*` to `permissions.allow` in `~/.claude/settings.json`
  - Auto-configures MCP server in `~/.claude/mcp.json`
  - Works on macOS, Linux, and Windows
  - Uses `jq` for safe JSON merging on Unix (with fallback)
- **Expanded tab pool** - Increased from 10 to 12 tabs shared across agents
  - Mercy system threshold unchanged (>4 tabs triggers notifications)
  - More headroom for multi-agent workflows
- **Screenshot purpose presets** - Suggestive quality settings based on intent
  - `quick-glance` (q:30, s:0.25) - Layout/navigation confirmation
  - `read-text` (q:60, s:0.5) - Reading content [DEFAULT]
  - `inspect-ui` (q:80, s:0.75) - UI details/small text
  - `full-detail` (q:95, s:1.0) - Pixel-perfect inspection
  - Agent can still override with explicit quality/scale parameters

### Bug Fixes

- **Allow file:// URLs** - Local file viewing now works
  - `file://` scheme added to allowed URL schemes
  - Enables viewing local HTML files for development and testing
  - Rationale: Claude Code runs locally with full filesystem access anyway
- **Improved error messages** - "Receiving end does not exist" now shows actionable info
  - `PAGE_LOAD_FAILED`: Page didn't load (server down, 404, etc.) - includes URL and hint
  - `RESTRICTED_PAGE`: about:, chrome:, moz-extension: pages can't run content scripts
  - `CONTENT_SCRIPT_UNAVAILABLE`: Generic fallback with tab info and retry hint
- **Session cleanup on exit** - MCP server now sends `goodbye` command on shutdown
  - Handles SIGINT, SIGTERM, SIGHUP, and beforeExit signals
  - Extension immediately closes all tabs owned by exiting agent
  - Also cleans up reservations and pending slot requests for that agent
  - Fallback: 2-minute orphan timeout still applies for hard crashes (SIGKILL)
- **Mercy system slot reservation** - Fixed critical bug where agents couldn't claim freed slots
  - Previously: `requestTabSpace` queued requests but freed slots could be stolen by any agent
  - Now: When a slot is freed (via `closeTab` or `grantTabSpace`), a 30-second reservation is created
  - Waiting agent can check `firefox_get_slot_requests` to see if they have a reservation
  - Reserved slots cannot be stolen by other agents during the TTL window
  - `createWindow` respects reservations (reserved agent bypasses POOL_FULL check)
- **Mutex timeout mismatch** - Code now matches documentation
  - `MUTEX_BUSY_THRESHOLD_MS` changed from 5000ms to 3000ms (as documented in v0.5.4 CHANGELOG)
  - Updated all wireframe and CLAUDE.md references
- **Request timeouts extended** - Now 150s (2.5 minutes) instead of 30s
  - `extension/background.js` - native host request timeout
  - `host/index.js` - CLI request timeout
  - `mcp/server.js` - socket connection timeout
  - Prevents timeout errors on long-running browser operations

### Updated

- Version bumped to 0.5.6 across all components
- Documentation consistency fixes for mutex timeout values

---

## v0.5.5 (2026-01-25)

**Windows 10/11 support + security hardening.**

### Features

- **Windows support** - Full Windows 10/11 compatibility
  - Named pipes (`\\.\pipe\claudezilla`) for Windows IPC
  - Platform-independent path resolution via `host/ipc.js` abstraction
  - Windows ACL via `icacls` for auth token file (user-only access)
  - PowerShell installer with `ConvertTo-Json` (safe serialization)

### Security

- **Path validation** - New `validatePath()` function in `ipc.js`
  - Prevents null byte injection
  - Blocks path traversal (`..`)
  - Rejects UNC network paths (except named pipes)
- **Environment variable validation** - `getSafeTempDir()` validates paths from `LOCALAPPDATA`, `TEMP`, `XDG_RUNTIME_DIR`
- **PowerShell hardening**
  - `Test-SafePath` function validates paths before use
  - Process check in uninstaller prevents race conditions

### Bug Fixes

- **Support link** - Popup support link now uses async/await properly

### Updated

- Version bumped to 0.5.5 across all components (9 files)
- GitHub Actions workflow for Windows CI testing

---

## v0.5.4 (2026-01-24)

**Security hardening + performance optimization.**

### Security

- **Expression validation** - `firefox_evaluate` now blocks dangerous patterns
  - Blocked: `fetch()`, `XMLHttpRequest`, `eval()`, `Function()`, `setTimeout/setInterval`
  - Blocked: `document.cookie`, `localStorage`, `sessionStorage`, dynamic `import()`
  - Expression length limit: 10,000 characters (prevents DoS)
- **Loop prompt sanitization** - `promptPreview` field truncates to 100 chars
  - Full prompt still stored internally for plugin hook
  - Logs and API responses only show truncated preview
- **Agent ID truncation** - Privacy-enhanced logging
  - `truncateAgentId()` helper shows first 12 chars + `...`
  - Applied to all orphan cleanup logs and error messages

### Performance

- **Selector alternative search optimization** - `findSelectorAlternatives()`
  - MAX_SEARCH limit: 100 elements per category (was unbounded)
  - Early exit when MAX_ALTERNATIVES (5) reached
  - For-of loops with break instead of forEach (allows early termination)
- **Screenshot mutex timeout reduced** - 3000ms (was 5000ms)
  - Agents get MUTEX_BUSY feedback faster
  - Reduces wait time in multi-agent scenarios

### Updated

- Version bumped to 0.5.4 across all components
- Features array includes `expression-validation` flag

---

## v0.5.3 (2026-01-18)

**Reconnection resilience + diagnostics.**

### Features

- **Auto-reconnect** - Extension automatically reconnects when host disconnects
  - Exponential backoff (1s → 30s) with max 10 attempts
  - Manual retry resets backoff state
  - Connection status available via `getConnectionStatus()` action
- **`firefox_diagnose` tool** - Comprehensive connection health check
  - Checks socket file existence and permissions
  - Validates auth token file
  - Tests connection ping with latency measurement
  - Reports extension version and tab pool status
  - Provides actionable recommendations for issues
- **MCP retry logic** - Automatic retry with backoff for transient failures
  - 3 retries with 100ms → 1000ms exponential backoff
  - Retries on ENOENT, ECONNREFUSED, ECONNRESET errors

### Improvements

- **Better error messages** - Connection errors now include diagnostic info
  - Shows socket/auth token state: `[Socket: exists/missing, Auth: exists/missing]`
  - Specific fix instructions for each error type
  - Clear guidance on how to reconnect

### Updated

- **MCP SDK** - Updated from 0.5.0 to 1.25.2 for Claude Code 2.1.x compatibility
  - Supports tool search auto-mode
  - Supports `list_changed` notifications

---

## v0.5.0 (2026-01-06)

**Focus loops + Enhanced autonomy.**

### Breaking Changes

- **Terminology:** "Concentration loops" renamed to "Focus loops" across all documentation and UI
  - MCP tool names unchanged: `firefox_start_loop`, `firefox_stop_loop`, `firefox_loop_status`
  - Only user-facing text updated (descriptions, comments, documentation)

### Features

- **`/focus` slash command** - Skill wrapper for starting focus loops
  - `plugin/commands/focus.md` - Start iterative development tasks
  - `plugin/commands/cancel-focus.md` - Stop active loops
  - `plugin/commands/help.md` - Usage documentation
- **Auto-retry system** - Smart DOM element waiting with enhanced error messages
  - `smartQuerySelector()` with configurable auto-wait (5s default timeout)
  - `buildElementNotFoundError()` provides selector suggestions when elements not found
  - `findSelectorAlternatives()` suggests similar IDs, buttons, links, aria-labels
  - `click()` and `type()` now async with auto-wait built-in
- **Task detection** - Automatic detection of iterative tasks for focus loop suggestions
  - New `mcp/task-detector.js` module with `TaskDetector` class
  - Keyword matching: TDD, iterate, refactor, "keep trying", "fix until"
  - Behavioral pattern analysis: repeated test runs, file edits, error patterns
  - Scoring system with confidence levels (low/medium/high)
- **Auto-loop settings in popup** - UI controls for task detection behavior
  - Enable/disable auto-detect iterative tasks (default: on)
  - Enable/disable auto-start loops without confirmation (default: off)
  - Configurable default max iterations (default: 15)
  - Settings stored in `browser.storage.local` under `focusLoops` key

### Updated

- Plugin metadata updated for focus loop terminology
- MCP server tool descriptions updated
- Documentation updated across CLAUDE.md, CHANGELOG.md, CLZ002

---

## v0.4.9 (2026-01-06)

**Hotfix: Popup version display.**

### Bug Fixes

- **Popup version string** - Fixed hardcoded v0.4.5 displaying in extension popup
  - Users saw v0.4.5 in popup while running v0.4.8 binary
  - Popup now displays correct runtime version (v0.4.9)

### Notes

- No functional changes to error handling or browser automation
- v0.4.8 was shipped but popup showed stale version — this corrects that UI oversight

---

## v0.4.8 (2026-01-06)

**Critical error handling + comprehensive documentation.**

### Features

- **Error reporting for all content-script commands** - Agents now get clear error messages
  - `firefox_click` - Reports "Element not found: selector" when target missing
  - `firefox_type` - Reports invalid selector or element not found
  - `firefox_getContent`, `firefox_scroll`, `firefox_waitFor`, `firefox_evaluate`, etc. - All properly propagate errors
  - `firefox_getPageState`, `firefox_getAccessibilitySnapshot`, `firefox_getConsoleLogs` - Errors no longer silently dropped
- **Comprehensive documentation** - Global CLAUDE.md updated with complete Claudezilla reference
  - Full tool list organized by category (Window/Tab, DOM, Content Analysis, DevTools, etc.)
  - Performance hints (use getPageState over screenshot, mutex details)
  - Multi-agent coordination explained (mercy system, orphaned cleanup)

### Bug Fixes

- **Silent error suppression** - Background.js now checks response.success flag
  - Previously: Content script errors → undefined response.result → empty response with no error
  - Now: Content script errors properly thrown and propagated to agents
  - Affects 11 commands: click, type, getContent, scroll, waitFor, evaluate, getElementInfo, getPageState, getAccessibilitySnapshot, pressKey, getConsoleLogs

### Breaking Changes

- None - all changes are backward compatible (errors were previously silent)

### Multi-Agent Safety

- Agents can now reliably detect failures and retry with different selectors
- Full visibility into what went wrong during browser automation
- Essential for giving Claude complete control over Firefox

---

## v0.4.5 (2026-01-06)

**Orphaned tab cleanup + support page optimization.**

### Features

- **Orphaned tab cleanup** - Automatic cleanup of tabs from disconnected agents
  - MCP server tracks agent heartbeats via command timestamps
  - Agents orphaned after 2 minutes of inactivity
  - Periodic cleanup check every 60s
  - All tabs from disconnected agent automatically closed
  - Freed space immediately available to active agents
  - Cleanup events logged to MCP server stderr
- **Support page layout** - Wider 2-column grid design
  - Container max-width increased from 500px to 900px
  - CSS Grid with cross-column alignment
  - All interactive elements standardized to 52px height
  - Responsive breakpoints maintained (768px tablet, 600px mobile)
- **Landing page spacing** - Hero section vertical spacing reduced (80px → 48px)

### Multi-Agent Safety

- Solves "ghost agent" problem where crashed/killed sessions hold tabs indefinitely
- Tab pool automatically recovers from disconnected agents

---

## v0.4.4 (2026-01-06)

**Fair multi-agent coordination.**

### Features

- **POOL_FULL error** - Agents can only evict their OWN tabs when pool is full
  - If agent has no tabs in pool, throws POOL_FULL instead of evicting others
  - Error includes owner breakdown (e.g., `agent_ec2e...: 7, agent_d99a...: 3`)
  - Hint guides agents to wait for others or request tab closure
- **MUTEX_BUSY error** - Screenshot contention now returns informative error
  - Shows which agent holds the mutex and for how long
  - Includes tab pool status and retry guidance
  - Prevents cascading timeouts during multi-agent work

### Multi-Agent Safety

- Tab eviction respects ownership - no silent stealing of other agents' tabs
- Clear communication when resources are contended
- Agents informed of contention rather than silently blocked or failed

---

## v0.4.3 (2026-01-06)

**Screenshot timing + crypto payments + CSS isolation.**

### Features

- **Dynamic screenshot readiness** - Replaces hardcoded delays with actual page signals
  - Network idle detection (waits for XHR/fetch/scripts to complete)
  - Visual idle (optional wait for images/fonts, 3s max)
  - Render settlement (double RAF + requestIdleCallback)
  - Timeline data in response shows wait breakdown
  - `skipReadiness` param for instant capture when page is known-ready
- **Helio crypto payments** - Solana/USDC option on support page

### Bug Fixes

- **Shadow DOM isolation** - Watermark CSS no longer corrupts page styles
- **Support page worker URL** - Fixed endpoint for website deployment

---

## v0.4.2 (2026-01-05)

**Focus loops.**

### Features

- **Ralph Wiggum-style loops** - Persistent iterative development until completion
  - `firefox_start_loop` - Start with prompt, max iterations, optional completion promise
  - `firefox_stop_loop` - Manual cancellation
  - `firefox_loop_status` - Check iteration count and state
- **Plugin system** - Stop hook enforcement via Unix socket
- **Browser UI** - Loop status in popup with iteration counter and stop button

### Bug Fixes

- **SVG transform fixes** - Speech bubble positioning after transform changes
- **Breathing animation removed** - Electrons/arms/bubble provide sufficient feedback

---

## v0.4.1 (2026-01-05)

**Website launch + support integration.**

### Features

- **claudezilla.com** - Marketing website on Cloudflare Pages
  - Home, extension setup, docs, and support pages
  - Retro-futuristic design matching extension aesthetic
- **Stripe integration** - Support/donation payments via Cloudflare Worker
- **Thank you modal** - Post-payment confirmation with font preloading

### Infrastructure

- **Cloudflare Pages** - Website deployed from `website/` directory
- **Cloudflare Worker** - Stripe checkout endpoint at `worker/`

---

## v0.4.0 (2026-01-05)

**Security hardening release.** Comprehensive audit fixing 15 vulnerabilities.

### Security

- Socket permissions set to 0600 (user-only)
- URL scheme validation (blocks javascript:, data:) — file:// allowed in v0.5.6
- Agent ID entropy increased to 128 bits
- Tab ownership enforcement for all content commands
- Window close blocked when other agents have tabs
- Request body capture removed from network monitoring
- Sensitive URL parameters redacted
- Debug log permissions set to 0600
- Buffer size limits (10MB) prevent memory exhaustion
- TMPDIR hijacking prevented via XDG_RUNTIME_DIR
- Install script permissions explicit (755/644)
- UUID-based request IDs prevent collision
- Console capture made opt-in
- CSS selector validation with length limits
- Screenshot race condition fixed

See [[CLZ003 Security Audit v0.4.5]] for full details.

### Bug Fixes

- **React/Angular input compatibility** - Type command now uses native value setter to work with framework-controlled inputs
- **Tab navigation** - Navigate command accepts `tabId` parameter to navigate owned tabs (ownership enforced)

### Enhancements

- **Click feedback** - Returns element `text`, `id`, and `className` for better debugging
- **Watermark improvements** - Moved to bottom-left corner, clickable to open popup, hover scale effect
- **Checkbox branding** - Popup checkboxes use favicon terracotta color (#D14D32)

### New Features

- **Welcome page** - Retro-futuristic onboarding with animated Godzilla logo, visual step-by-step permission guide
- **First-run UX** - Automatically shows welcome page when private window permission not enabled
- **Screenshot compression toggle** - User-configurable JPEG vs PNG format (default: compressed)
- **Permission status indicator** - Shows private window permission state in popup

### Visual Polish (2026-01-05)

- **Hero logo redesign** - "Atomic Kaiju" aesthetic with tesseract frame, orbiting electrons, conical spines, cyclops eye, asymmetric bendy arms, rounded feet
- **Watermark updates** - Conical spines with glow, z-index layering fix, cyclops eye, 20% larger (84→100px)
- **Watermark animations** - Breathing scale animation (1.20→1.24) only when active, glow throb effect, soft dissolve edges on elliptical glow
- **Speech bubble feature** - Tiny 8x8px white bubble with music note (♪) appears when Claude is working, positioned at `top: 37px, right: 34px` relative to watermark container, diagonal tail pointing to monster's mouth, bobbing note animation
- **Arms rendering fix** - Moved to render after glow layer so they appear in front (z-index correction)
- **Tesseract scaling** - Fixed clipping at container's rounded corners by using 1.20 scale factor
- **Focusglow enhancements** - 1s fade in, 2s fade out, pixie dust particle animation
- **Favicon** - Conical filled spines (matching hero/watermark)
- **Tagline typography** - Orbitron font, white color

### Infrastructure

- **Repo transfer** - Moved to `boot-industries/claudezilla` organization
- **README** - Updated clone URL, added Issues link

---

## v0.3.1 (2026-01-05)

**Multi-agent safety.**

### Features

- Tab ownership tracking (each tab knows its creator)
- Screenshot mutex (serialized to prevent collisions)
- Agent IDs generated per MCP server instance

---

## v0.3.0 (2026-01-04)

**Payload optimization.**

### Features

- Content truncation (50K chars default)
- HTML excluded by default (opt-in)
- Accessibility tree capped at 200 nodes
- Page state configurable limits

---

## v0.2.0 (2026-01-04)

**Visual effects.**

### Features

- Focus glow effect follows Claude's interactions
- Watermark badge with animated electrons
- Tab groups support (Firefox 138+)

---

## v0.1.0 (2026-01-03)

**Fast page analysis.**

### Features

- `getPageState` - Structured JSON extraction
- `getAccessibilitySnapshot` - Semantic tree
- Multi-session window targeting

---

## v0.0.3 (2026-01-02)

**Permission gating.**

### Features

- Auto-detect "Run in Private Windows" permission
- Navigate without tabId restricted in private mode (use tabId for owned tabs)

---

## v0.0.2 (2026-01-01)

**DevTools commands.** (Planned - not implemented)

### Planned

- Console capture
- Network monitoring
- JavaScript evaluation
- Element inspection

---

## v0.0.1 (2025-12-31)

**Initial release.**

### Features

- Native messaging bridge
- Basic browser control (navigate, click, type)
- Screenshot capture
- MCP server integration

## Tags

#changelog #clz
