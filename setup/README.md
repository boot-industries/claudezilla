# Claudezilla

Let your coding agent use Firefox. This package installs the helper that connects the Claudezilla add-on to Claude Code, Codex, Antigravity, OMP and other MCP clients.

You need Firefox and Node.js 18.17 or newer. It works on macOS, Linux and Windows.

## Install or update

1. Run:

   ```
   npx -y claudezilla@latest setup
   ```

2. Install the add-on: https://addons.mozilla.org/firefox/addon/claudezilla/
3. Restart Firefox, then restart your agent sessions.

Run the same command to update. Your own settings for the claudezilla server are kept.

## Other commands

```
npx -y claudezilla@latest status      # check the installation
npx -y claudezilla@latest uninstall   # remove the helper and its registrations
```

`setup` connects every agent it finds: Claude Code, Codex, Antigravity, OMP, Pi and Mercury. Pi needs version 0.99 or newer. For Hermes Agent, and where a setting cannot be changed safely, it prints what to add.

Use `--target claude`, `codex`, `antigravity`, `omp`, `pi`, `mercury` or `hermes` for one agent, and `--profile NAME` for one OMP profile.

## What it changes

- Copies the helper to `~/.claudezilla/helper` (Windows: `%LOCALAPPDATA%\claudezilla\helper`).
- Tells Firefox where the helper is.
- Registers the MCP server and the `claudezilla-browser` skill with your agents, and allows its tools in Claude Code. Claude Code still asks before an agent runs JavaScript in a page or takes over one of your own tabs.

Documentation and source: https://github.com/boot-industries/claudezilla
