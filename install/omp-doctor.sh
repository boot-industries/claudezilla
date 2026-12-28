#!/bin/bash

# Claudezilla OMP registration doctor.
#
# Check-only: reads OMP mcp.json files and the Firefox native messaging
# manifest, changes nothing. Safe to run standalone at any time, or at the
# end of an installer run.
#
# Usage:
#   omp-doctor.sh                  check the default OMP profile + every profile
#   omp-doctor.sh --profile NAME  check one named profile only
#   omp-doctor.sh --strict        exit 1 when anything is missing

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

ONLY_PROFILE=""
STRICT=0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --profile|-P)
            ONLY_PROFILE="${2:-}"
            shift 2
            ;;
        --strict)
            STRICT=1
            shift
            ;;
        *)
            shift
            ;;
    esac
done

have_jq() { command -v jq &> /dev/null; }

# Registered = mcp.json exists and carries a claudezilla server entry.
is_registered() {
    local f="$1"
    [ -f "$f" ] || return 1
    if have_jq; then
        jq -e '.mcpServers.claudezilla' "$f" &> /dev/null
    else
        grep -q '"claudezilla"' "$f"
    fi
}

shorten() { echo "${1/#$HOME/~}"; }

OS="$(uname -s)"
case "$OS" in
    Darwin) MANIFEST="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/claudezilla.json" ;;
    Linux)  MANIFEST="$HOME/.mozilla/native-messaging-hosts/claudezilla.json" ;;
    *)      MANIFEST="" ;;
esac

echo "Claudezilla OMP doctor (check-only)"
echo "  repo: $(shorten "$PROJECT_DIR")"

registered=0
missing=0

# --- OMP registrations ------------------------------------------------------
TARGETS=("$HOME/.omp/agent/mcp.json")
if [ -n "$ONLY_PROFILE" ]; then
    TARGETS=("$HOME/.omp/profiles/$ONLY_PROFILE/agent/mcp.json")
    if [ ! -d "$HOME/.omp/profiles/$ONLY_PROFILE" ]; then
        echo "  [WARN] profile '$ONLY_PROFILE' not found under $(shorten "$HOME/.omp/profiles")"
    fi
else
    for d in "$HOME/.omp/profiles"/*/agent; do
        [ -d "$d" ] && TARGETS+=("$d/mcp.json")
    done
fi

for f in "${TARGETS[@]}"; do
    if is_registered "$f"; then
        echo "  registered: $(shorten "$f")"
        registered=$((registered + 1))
    else
        echo "  missing:    $(shorten "$f")"
        missing=$((missing + 1))
    fi
done

# --- Firefox native messaging manifest ---------------------------------------
if [ -z "$MANIFEST" ]; then
    echo "  manifest:   unsupported OS ($OS) — skipped"
elif [ ! -f "$MANIFEST" ]; then
    echo "  manifest:   MISSING $(shorten "$MANIFEST")"
    missing=$((missing + 1))
elif have_jq; then
    mfg_name="$(jq -r '.name // empty' "$MANIFEST" 2>/dev/null)"
    host_path="$(jq -r '.path // empty' "$MANIFEST" 2>/dev/null)"
    if [ "$mfg_name" != "claudezilla" ]; then
        echo "  manifest:   INVALID name in $(shorten "$MANIFEST") (want 'claudezilla', got '${mfg_name:-empty}')"
        missing=$((missing + 1))
    elif [ -z "$host_path" ] || [ ! -x "$host_path" ]; then
        echo "  manifest:   BROKEN host path '${host_path:-empty}' — regenerate with the installer"
        missing=$((missing + 1))
    else
        echo "  manifest:   ok $(shorten "$MANIFEST") -> $(shorten "$host_path")"
    fi
else
    echo "  manifest:   present ($(shorten "$MANIFEST")) — jq absent, deep check skipped"
fi

echo ""
echo "Summary: $registered registered, $missing missing"
if [ "$STRICT" -eq 1 ] && [ "$missing" -gt 0 ]; then
    exit 1
fi
exit 0
