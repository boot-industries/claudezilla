#!/bin/bash
# Claudezilla on a Linux machine without a screen:
# - this checkout as the helper (claudezilla setup --dev)
# - a dedicated headless Firefox profile with the extension from this checkout
# - a launch script and a systemd user service
#
# On a desktop, use this instead: npx -y claudezilla@latest setup
#
# Options are passed on to setup: --target NAME, --profile NAME

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

for tool in node npm; do
    command -v "$tool" > /dev/null || { echo "Error: $tool not found. Install Node.js 18.17 or newer first."; exit 1; }
done

echo "Installing MCP dependencies..."
(cd "$PROJECT_DIR/mcp" && npm ci --quiet --ignore-scripts)

node "$PROJECT_DIR/setup/cli.mjs" setup --dev "$@"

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

