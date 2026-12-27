#!/bin/bash

# Claudezilla Installer for Linux
# - Native messaging host + manifest
# - MCP dependencies
# - Claude Code permissions + MCP config
# - Firefox permanent extension install (headless profile)
# - systemd user service + launch script

set -e

# Target harness: claude (default), omp, hermes, pi, mercury, all
# --profile <name> limits OMP registration to one named profile.
TARGET="claude"
PROFILE=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --target|-t)
            TARGET="${2:-claude}"
            shift 2
            ;;
        --profile|-P)
            PROFILE="${2:-}"
            shift 2
            ;;
        *)
            shift
            ;;
    esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
HOST_PATH="$PROJECT_DIR/host/index.js"
NATIVE_HOSTS_DIR="$HOME/.mozilla/native-messaging-hosts"

echo "Claudezilla Installer (Linux)"
echo "=============================="
echo "Target: $TARGET"
echo ""
# ---------------------------------------------------------------------------
# 1. Preflight
# ---------------------------------------------------------------------------

if [ ! -f "$HOST_PATH" ]; then
    echo "Error: Host script not found at $HOST_PATH"
    exit 1
fi

# ---------------------------------------------------------------------------
# 2. Native messaging host
# ---------------------------------------------------------------------------

chmod 755 "$HOST_PATH"
echo "Set host permissions to 755: $HOST_PATH"

# Resolve absolute node path (GUI-launched Firefox may not have full PATH)
NODE_PATH="$(command -v node 2>/dev/null)"
if [ -z "$NODE_PATH" ]; then
    echo "Error: node not found in PATH. Please install Node.js first."
    exit 1
fi
echo "Found Node.js at: $NODE_PATH"

# Create wrapper script with absolute node path
WRAPPER_PATH="$PROJECT_DIR/host/run.sh"
cat > "$WRAPPER_PATH" << WRAPPER_EOF
#!/bin/bash
exec "$NODE_PATH" "$HOST_PATH" "\$@"
WRAPPER_EOF
chmod 755 "$WRAPPER_PATH"
echo "Created host wrapper: $WRAPPER_PATH"

mkdir -p "$NATIVE_HOSTS_DIR"

MANIFEST_PATH="$NATIVE_HOSTS_DIR/claudezilla.json"
cat > "$MANIFEST_PATH" << EOF
{
  "name": "claudezilla",
  "description": "Claude Code Firefox browser automation bridge",
  "path": "$WRAPPER_PATH",
  "type": "stdio",
  "allowed_extensions": ["claudezilla@boot.industries"]
}
EOF
chmod 644 "$MANIFEST_PATH"
echo "Native manifest: $MANIFEST_PATH"

# ---------------------------------------------------------------------------
# 3. MCP dependencies
# ---------------------------------------------------------------------------

MCP_DIR="$PROJECT_DIR/mcp"
if [ -f "$MCP_DIR/package.json" ]; then
    command -v npm >/dev/null 2>&1 || { echo "Error: npm not found. Please install Node.js and npm first."; exit 1; }
    echo "Installing MCP dependencies..."
    cd "$MCP_DIR" && npm install --quiet --ignore-scripts
    cd "$PROJECT_DIR"
    echo "MCP dependencies installed."
fi

# ---------------------------------------------------------------------------
# 4. Client Registration by Target
# ---------------------------------------------------------------------------

install_claude() {
    echo "Configuring Claude Code..."
    local CLAUDE_DIR="$HOME/.claude"
    local SETTINGS_FILE="$CLAUDE_DIR/settings.json"
    local MCP_FILE="$CLAUDE_DIR/mcp.json"
    local MCP_SERVER_PATH="$PROJECT_DIR/mcp/server.js"
    local PERMISSIONS_FILE="$PROJECT_DIR/install/claude-permissions.json"
    mkdir -p "$CLAUDE_DIR"

    # Permission allow-list. The old blanket "mcp__claudezilla__*" entry also
    # allowed firefox_evaluate without a prompt, so it is removed and replaced
    # by the explicit tool list (install/claude-permissions.json). Releases up to
    # 0.7.7 also pre-approved firefox_attach_tab; that entry is removed too.
    if command -v jq &> /dev/null; then
        local ALLOWED_TOOLS
        ALLOWED_TOOLS="$(jq -c '.allow' "$PERMISSIONS_FILE")"
        if [ -f "$SETTINGS_FILE" ]; then
            jq --argjson tools "$ALLOWED_TOOLS" \
                '.permissions.allow = (((.permissions.allow // []) | map(select(. != "mcp__claudezilla__*" and . != "mcp__claudezilla__firefox_attach_tab"))) + $tools | unique)' \
                "$SETTINGS_FILE" > "$SETTINGS_FILE.tmp" && mv "$SETTINGS_FILE.tmp" "$SETTINGS_FILE" \
                || echo "  [WARN] could not update $SETTINGS_FILE"
        else
            jq -n --argjson tools "$ALLOWED_TOOLS" '{permissions:{allow:$tools}}' > "$SETTINGS_FILE"
        fi
        echo "  Permissions: $SETTINGS_FILE"
    else
        echo "  [WARN] jq not found — manually add the tool names from"
        echo "         $PERMISSIONS_FILE to permissions.allow in $SETTINGS_FILE"
    fi
    echo "  Note: firefox_evaluate is not allowed by default. Enable it in the Claudezilla"
    echo "        popup (Settings -> Allow JavaScript evaluation) and add"
    echo "        \"mcp__claudezilla__firefox_evaluate\" to permissions.allow in $SETTINGS_FILE."
    echo "        firefox_attach_tab is not allowed by default either: Claude Code asks before an agent drives one of your own tabs."

    # Register the MCP server via the Claude Code CLI (user scope -> ~/.claude.json).
    # ~/.claude/mcp.json is not read by Claude Code (see issue #24).
    if command -v claude &> /dev/null; then
        claude mcp remove --scope user claudezilla &> /dev/null || true
        if claude mcp add --scope user claudezilla -- node "$MCP_SERVER_PATH"; then
            echo "  MCP server registered (user scope)"
        else
            echo "  [WARN] 'claude mcp add' failed — run manually:"
            echo "    claude mcp add --scope user claudezilla -- node \"$MCP_SERVER_PATH\""
        fi
    else
        echo "  [WARN] claude CLI not found — after installing Claude Code, run:"
        echo "    claude mcp add --scope user claudezilla -- node \"$MCP_SERVER_PATH\""
    fi

    # Older installers wrote the server into ~/.claude/mcp.json, which Claude
    # Code does not read. Drop the stale entry so the file does not suggest a
    # registration that is not there.
    if [ -f "$MCP_FILE" ] && command -v jq &> /dev/null; then
        jq 'del(.mcpServers.claudezilla) | (if ((.mcpServers // {}) | length) == 0 then del(.mcpServers) else . end)' \
            "$MCP_FILE" > "$MCP_FILE.tmp" && mv "$MCP_FILE.tmp" "$MCP_FILE" \
            && echo "  Removed stale entry from $MCP_FILE"
    fi

    link_skill "$HOME/.claude/skills"
}

# Symlink the portable claudezilla-browser Agent Skill into a skills directory.
link_skill() {
    local SKILLS_DIR="$1"
    local DEST="$SKILLS_DIR/claudezilla-browser"
    mkdir -p "$SKILLS_DIR"
    # ln -sfn would create the link inside an existing real directory (a copied skill)
    if [ -d "$DEST" ] && [ ! -L "$DEST" ]; then
        echo "  [NOTE] $DEST is a real directory, not a link; remove it and rerun to link the skill."
        return 0
    fi
    ln -sfn "$PROJECT_DIR/plugin/skills/claudezilla-browser" "$DEST"
    echo "  Skill: $DEST"
}

# Register claudezilla in one OMP mcp.json, preserving every other entry.
# Rerun-safe: the entry is overwritten in place.
register_omp_mcp() {
    local MCP_FILE="$1"
    mkdir -p "$(dirname "$MCP_FILE")"
    if command -v jq &> /dev/null; then
        if [ -f "$MCP_FILE" ]; then
            jq --argjson cfg "$MCP_SERVER_CONFIG" '.mcpServers.claudezilla = $cfg' \
                "$MCP_FILE" > "$MCP_FILE.tmp" && mv "$MCP_FILE.tmp" "$MCP_FILE"
        else
            echo "{\"mcpServers\":{\"claudezilla\":$MCP_SERVER_CONFIG}}" | jq '.' > "$MCP_FILE"
        fi
        echo "  registered: $MCP_FILE"
    else
        echo "  [WARN] jq not found — manually add claudezilla to $MCP_FILE under mcpServers:"
        echo "    \"claudezilla\": $MCP_SERVER_CONFIG"
    fi
}

install_omp() {
    echo "Configuring Oh My Pi (OMP)..."
    # omp does not show MCP images inline, so screenshots are also written to disk.
    MCP_SERVER_CONFIG="{\"command\":\"node\",\"args\":[\"$PROJECT_DIR/mcp/server.js\"],\"timeout\":120000,\"env\":{\"CLAUDEZILLA_SCREENSHOT_FILES\":\"1\"}}"

    if [ -n "$PROFILE" ]; then
        # --profile NAME: register only that named profile.
        local PDIR="$HOME/.omp/profiles/$PROFILE"
        if [ ! -d "$HOME/.omp/profiles" ]; then
            echo "  [WARN] $HOME/.omp/profiles does not exist — skipping named profile"
        elif [ ! -d "$PDIR" ]; then
            echo "  [WARN] profile '$PROFILE' not found under ~/.omp/profiles — skipping"
            echo "         (run 'omp --profile $PROFILE' once to create it, then rerun)"
        else
            register_omp_mcp "$PDIR/agent/mcp.json"
        fi
    else
        # Default profile plus every existing named profile. OMP reads each
        # profile's agent/mcp.json independently; ~/.omp/agent/mcp.json only
        # ever covers the default profile.
        register_omp_mcp "$HOME/.omp/agent/mcp.json"
        local d
        for d in "$HOME/.omp/profiles"/*/agent; do
            [ -d "$d" ] && register_omp_mcp "$d/mcp.json"
        done
    fi

    local LEGACY_MCP_FILE="$HOME/.omp/mcp.json"
    if [ -f "$LEGACY_MCP_FILE" ] && command -v jq &> /dev/null && jq -e '.mcpServers.claudezilla' "$LEGACY_MCP_FILE" &> /dev/null; then
        echo "  [NOTE] ~/.omp/mcp.json is not omp's user MCP file; its claudezilla entry can be removed."
    fi

    link_skill "$HOME/.agents/skills"
}

install_hermes() {
    echo "Configuring Hermes Agent..."
    local HERMES_DIR="${HERMES_HOME:-$HOME/.hermes}"
    echo "  Add Claudezilla to $HERMES_DIR/config.yaml:"
    echo ""
    echo "    mcp_servers:"
    echo "      claudezilla:"
    echo "        command: node"
    echo "        args: [\"$PROJECT_DIR/mcp/server.js\"]"
    echo "        env:"
    echo "          CLAUDEZILLA_SCREENSHOT_FILES: \"1\""
    echo ""
    echo "  Hermes reads skills only from $HERMES_DIR/skills. To load the claudezilla-browser"
    echo "  skill, also add to $HERMES_DIR/config.yaml:"
    echo ""
    echo "    skills:"
    echo "      external_dirs: [~/.agents/skills]"
    echo ""

    link_skill "$HOME/.agents/skills"
}

install_pi() {
    echo "Configuring Pi Agent..."
    echo "  Add Claudezilla to ~/.pi/agent/mcp.json:"
    echo ""
    echo "    {\"mcpServers\":{\"claudezilla\":{\"command\":\"node\",\"args\":[\"$PROJECT_DIR/mcp/server.js\"],\"env\":{\"CLAUDEZILLA_SCREENSHOT_FILES\":\"1\"}}}}"
    echo ""

    link_skill "$HOME/.agents/skills"
}

install_mercury() {
    echo "Configuring Mercury..."
    local MCP_SERVER_PATH="$PROJECT_DIR/mcp/server.js"
    echo "  (a) Mercury Agent: add Claudezilla to ~/.mercury/mercury.yaml:"
    echo ""
    echo "    mcp:"
    echo "      servers:"
    echo "        claudezilla:"
    echo "          transport: stdio"
    echo "          command: $NODE_PATH"
    echo "          args: [\"$MCP_SERVER_PATH\"]"
    echo "          env:"
    echo "            CLAUDEZILLA_SCREENSHOT_FILES: \"1\""
    echo "          tools:"
    echo "            allow: [\"*\"]"
    echo ""
    echo "  (b) Mercury CLI: run"
    echo ""
    echo "    mercury mcp add -s user claudezilla -- node \"$MCP_SERVER_PATH\""
    echo ""
    echo "    (see https://mercury-cli.ai/docs/mcps-and-skills/ if your version's flags differ)"
    echo ""

    if [ -d "$HOME/.mercury" ]; then
        link_skill "$HOME/.mercury/skills"
    else
        echo "  Skill: skipped (~/.mercury not found; re-run with --target mercury after installing Mercury Agent)"
    fi
}

case "$TARGET" in
    claude)
        install_claude
        ;;
    omp)
        install_omp
        ;;
    hermes)
        install_hermes
        ;;
    pi)
        install_pi
        ;;
    mercury)
        install_mercury
        ;;
    all)
        install_claude
        install_omp
        install_hermes
        install_pi
        install_mercury
        ;;
    *)
        echo "Unknown target: $TARGET. Choose from: claude, omp, hermes, pi, mercury, all."
        exit 1
        ;;
esac
# ---------------------------------------------------------------------------
# 5. Firefox permanent extension install
# ---------------------------------------------------------------------------

echo ""
echo "Setting up Firefox headless profile..."

# Detect Firefox binary (prefer ESR)
FIREFOX_BIN=""
for candidate in firefox-esr firefox; do
    if command -v "$candidate" &> /dev/null; then
        FIREFOX_BIN="$candidate"
        break
    fi
done

if [ -z "$FIREFOX_BIN" ]; then
    echo ""
    echo "[WARN] Firefox not found — skipping extension install."
    echo "       Install firefox-esr then re-run:"
    echo "         sudo apt install firefox-esr   # Debian/Ubuntu"
    echo "         sudo dnf install firefox       # Fedora"
    echo "       Then re-run: $0"
else
    # Warn if not ESR — signature enforcement can't be disabled on release Firefox
    if ! "$FIREFOX_BIN" --version 2>/dev/null | grep -qi "esr"; then
        echo ""
        echo "  [WARN] firefox-esr is recommended for headless/unsigned extension use."
        echo "         Release Firefox may block unsigned extensions regardless of profile settings."
        echo "         sudo apt install firefox-esr"
        echo "  Continuing anyway..."
    fi

    # Build XPI (zip the extension directory)
    XPI_DIR="$PROJECT_DIR/web-ext-artifacts"
    XPI_PATH="$XPI_DIR/claudezilla.xpi"
    mkdir -p "$XPI_DIR"

    if command -v web-ext &> /dev/null; then
        web-ext build --source-dir="$PROJECT_DIR/extension" \
            --artifacts-dir="$XPI_DIR" --overwrite-dest --quiet
        # web-ext names it with the version; normalise to stable filename
        find "$XPI_DIR" -name "claudezilla-*.xpi" -exec mv {} "$XPI_PATH" \; 2>/dev/null || true
    elif command -v zip &> /dev/null; then
        cd "$PROJECT_DIR/extension" && zip -r "$XPI_PATH" . -q && cd "$PROJECT_DIR"
    else
        echo "  [ERROR] Neither web-ext nor zip found. Install zip and re-run."
        exit 1
    fi
    echo "  Built XPI: $XPI_PATH"

    # Create dedicated headless profile
    PROFILE_DIR="$HOME/.mozilla/firefox/claudezilla-headless"
    mkdir -p "$PROFILE_DIR/extensions"

    cat > "$PROFILE_DIR/user.js" << 'USERJS_EOF'
// Claudezilla headless profile — disable extension signature enforcement
user_pref("xpinstall.signatures.required", false);
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
USERJS_EOF

    # Sideload extension into profile
    [ -f "$XPI_PATH" ] || { echo "Error: XPI not found at $XPI_PATH. Build the extension first."; exit 1; }
    cp "$XPI_PATH" "$PROFILE_DIR/extensions/claudezilla@boot.industries.xpi" || { echo "Error: Failed to copy XPI to Firefox profile"; exit 1; }
    echo "  Extension sideloaded into profile: $PROFILE_DIR"

    # Register profile in profiles.ini
    PROFILES_INI="$HOME/.mozilla/firefox/profiles.ini"
    mkdir -p "$(dirname "$PROFILES_INI")"
    if [ ! -f "$PROFILES_INI" ]; then
        cat > "$PROFILES_INI" << PROFILES_EOF
[General]
StartWithLastProfile=0

[Profile0]
Name=claudezilla-headless
IsRelative=0
Path=$PROFILE_DIR
PROFILES_EOF
        echo "  Created profiles.ini"
    elif ! grep -q "claudezilla-headless" "$PROFILES_INI"; then
        # Find next available profile index
        NEXT_IDX=$(grep -c '^\[Profile' "$PROFILES_INI" 2>/dev/null || echo 0)
        cat >> "$PROFILES_INI" << PROFILES_EOF

[Profile${NEXT_IDX}]
Name=claudezilla-headless
IsRelative=0
Path=$PROFILE_DIR
PROFILES_EOF
        echo "  Registered profile in $PROFILES_INI"
    else
        echo "  Profile already registered in $PROFILES_INI"
    fi

    # Launch script
    LAUNCH_SCRIPT="$PROJECT_DIR/start-browser.sh"
    cat > "$LAUNCH_SCRIPT" << LAUNCH_EOF
#!/bin/bash
# Start Firefox headless with the Claudezilla profile.
# Usage: ./start-browser.sh
exec $FIREFOX_BIN --headless --no-remote --profile "$PROFILE_DIR" "\$@"
LAUNCH_EOF
    chmod 755 "$LAUNCH_SCRIPT"
    echo "  Launch script: $LAUNCH_SCRIPT"

    # systemd user service
    SYSTEMD_DIR="$HOME/.config/systemd/user"
    mkdir -p "$SYSTEMD_DIR"
    cat > "$SYSTEMD_DIR/claudezilla-browser.service" << SERVICE_EOF
[Unit]
Description=Claudezilla Firefox Headless Browser
After=network.target

[Service]
Type=simple
ExecStart=$FIREFOX_BIN --headless --no-remote --profile $PROFILE_DIR
Restart=on-failure
RestartSec=5s
StandardInput=null
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
SERVICE_EOF

    systemctl --user daemon-reload 2>/dev/null || true
    echo "  systemd service written: claudezilla-browser.service"
    echo "  Enable with: systemctl --user enable --now claudezilla-browser"
fi

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------

echo ""
echo "Claudezilla installation complete."
echo ""
echo "To start the browser:"
echo "  Manually:  $PROJECT_DIR/start-browser.sh"
echo "  Service:   systemctl --user enable --now claudezilla-browser"
echo ""
echo "All Claudezilla tools except firefox_evaluate and firefox_attach_tab will run without permission prompts."

# ---------------------------------------------------------------------------
# Installation check (same checks run standalone by install/omp-doctor.sh)
# ---------------------------------------------------------------------------

echo ""
if [ -n "$PROFILE" ]; then
    "$SCRIPT_DIR/omp-doctor.sh" --profile "$PROFILE" || true
else
    "$SCRIPT_DIR/omp-doctor.sh" || true
fi
