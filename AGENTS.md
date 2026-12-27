# Claudezilla: Firefox browser automation for coding agents

Flow: `extension/` (Firefox, MV2) <-> `host/` (native messaging, Node) <-> `mcp/` <-> agent. Also `plugin/`, `website/`, `worker/`, `install/`.

**PREFIX:** CLZ. **docs_mode:** none. PREFIX docs are local and untracked, in `docs/clz/` of the main checkout; this repository is public.

## Commands

```bash
pnpm test
pnpm lint:ext
pnpm build:ext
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
|Host, IPC, installers, CI, dependencies|`host-and-security` skill|
|Security model|[SECURITY.md](./SECURITY.md)|
