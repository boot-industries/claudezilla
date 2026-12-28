# Claudezilla: Firefox browser automation for coding agents

Flow: `extension/` (Firefox, MV2) <-> `host/` (native messaging, Node) <-> `mcp/` <-> agent. Also `setup/` (the `npx claudezilla` command), `scripts/` (npm package build), `install/` (tool allow-list, headless Linux), `plugin/`, `website/`, `worker/`.

**PREFIX:** CLZ. **docs_mode:** none. PREFIX docs are local and untracked, in `docs/clz/` of the main checkout; this repository is public.

`setup/`: `cli.mjs` (entry), `main.mjs` (setup, status, uninstall), `context.mjs` (paths per system), `helper.mjs` (helper folder, Firefox registration), `agents.mjs` (agents, skill links, old clones), `servers.mjs` (MCP server entries), `codex.mjs`, `mercury.mjs`, `commands.mjs` (running programs, finding Node), `files.mjs`, `README.md` (npm package page).

## Commands

```bash
pnpm test
pnpm lint:ext
pnpm build:ext
pnpm build:package   # npm package in dist/
pnpm setup:dev       # changes your real agent and Firefox configuration to use this checkout
wrangler pages deploy website --project-name=claudezilla   # manual; CDN takes 2-5 min
```

## Non-obvious rules

- Extension ID: `claudezilla@boot.industries`.
- The host inherits Firefox's environment, not the MCP server's.
- Watermark speech bubble position in `extension/content.js` is locked: `top: 36px`, `right: 32px`.

## Read before you act

|Before changing|Read|
|---|---|
|Commands, tab ownership, tab pool|`browser-commands` skill|
|Host, IPC, setup, updates, npm package, CI, dependencies|`host-and-security` skill|
|Security model|[SECURITY.md](./SECURITY.md)|
