#!/usr/bin/env bash
# ============================================================
# install-service.sh - install/uninstall the bot as a systemd service
# ============================================================
#   sudo ./install-service.sh install [--user NAME]
#   sudo ./install-service.sh uninstall
#
# install:   fills minecraft-bot.service with this folder, the path of node
#            and the user, copies it to /etc/systemd/system/, then enables it
#            (and starts it, if the setup looks complete).
# uninstall: stops, disables and removes the service. It does NOT touch
#            config.js, state.json or the Minecraft servers.

set -euo pipefail

SERVICE_NAME="minecraft-bot"
UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
BOT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
TEMPLATE="${BOT_DIR}/${SERVICE_NAME}.service"

usage() {
    echo "Usage: sudo $0 install [--user NAME] | uninstall"
    exit "${1:-1}"
}

die() { echo "Error: $*" >&2; exit 1; }

# sed-escape a replacement string (delimiter | plus & and \)
esc() { printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'; }

[ $# -ge 1 ] || usage
ACTION="$1"; shift
case "$ACTION" in -h|--help|help) usage 0 ;; esac

TARGET_USER="${SUDO_USER:-}"
while [ $# -gt 0 ]; do
    case "$1" in
        --user) [ $# -ge 2 ] || usage; TARGET_USER="$2"; shift 2 ;;
        *) usage ;;
    esac
done

# Needs root to write in /etc/systemd/system: re-run through sudo
if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || die "run this script as root (sudo not found)."
    exec sudo bash "$0" "$ACTION" "$@"
fi

command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] \
    || die "systemd not found: this script only supports systemd."

# ------------------------------------------------------------
uninstall() {
    if [ ! -f "$UNIT_PATH" ]; then
        echo "Service ${SERVICE_NAME} is not installed (${UNIT_PATH} not found)."
        exit 0
    fi
    systemctl stop "$SERVICE_NAME" 2>/dev/null || true
    systemctl disable "$SERVICE_NAME" 2>/dev/null || true
    rm -f "$UNIT_PATH"
    systemctl daemon-reload
    systemctl reset-failed "$SERVICE_NAME" 2>/dev/null || true
    echo "Service ${SERVICE_NAME} removed."
    echo "config.js, state.json and the Minecraft servers were not touched:"
    echo "any Minecraft server that was running is still running."
}

# ------------------------------------------------------------
install_service() {
    [ -f "$TEMPLATE" ] || die "template not found: ${TEMPLATE}"
    [ -f "${BOT_DIR}/bot.js" ] || die "bot.js not found in ${BOT_DIR}"

    # User that will run the bot (not root)
    if [ -z "$TARGET_USER" ] || [ "$TARGET_USER" = "root" ]; then
        die "cannot tell which user should run the bot. Use: sudo $0 install --user NAME"
    fi
    id "$TARGET_USER" >/dev/null 2>&1 || die "user \"${TARGET_USER}\" does not exist."

    # Path of node: NODE_BIN env, then PATH, then the user's login shell (nvm etc.)
    NODE_BIN="${NODE_BIN:-$(command -v node 2>/dev/null || true)}"
    if [ -z "$NODE_BIN" ]; then
        NODE_BIN="$(sudo -u "$TARGET_USER" bash -lc 'command -v node' 2>/dev/null || true)"
    fi
    [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] \
        || die "node not found. Install Node.js 18+ or run: sudo NODE_BIN=/path/to/node $0 install"
    NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    [ "$NODE_MAJOR" -ge 18 ] 2>/dev/null \
        || die "Node.js 18 or newer is required (found: $("$NODE_BIN" -v 2>/dev/null || echo unknown))."

    # The service user must be able to read the bot folder and write in it
    sudo -u "$TARGET_USER" test -r "${BOT_DIR}/bot.js" \
        || die "user ${TARGET_USER} cannot read ${BOT_DIR}."
    sudo -u "$TARGET_USER" test -w "$BOT_DIR" \
        || die "user ${TARGET_USER} cannot write in ${BOT_DIR} (state.json and logs/ live there)."

    # Things that would make the bot fail right away: install, but do not start
    PROBLEMS=()
    [ -d "${BOT_DIR}/node_modules/discord.js" ] \
        || PROBLEMS+=("dependencies missing: run \"npm install\" in ${BOT_DIR}")
    # (comment lines are skipped; placeholders look like <UPPER_CASE_NAME>)
    if grep -vE '^[[:space:]]*//' "${BOT_DIR}/config.js" 2>/dev/null | grep -qE '<[A-Z][A-Z0-9_]*>'; then
        PROBLEMS+=("config.js still contains <PLACEHOLDER> values: fill them in")
    fi
    command -v unzip >/dev/null 2>&1 \
        || echo "Warning: \"unzip\" not found: automatic updates need it (e.g. sudo apt install unzip / sudo pacman -S unzip)."

    # Build and install the unit
    sed -e "s|__USER__|$(esc "$TARGET_USER")|g" \
        -e "s|__BOT_DIR__|$(esc "$BOT_DIR")|g" \
        -e "s|__NODE__|$(esc "$NODE_BIN")|g" \
        "$TEMPLATE" > "$UNIT_PATH"
    chmod 644 "$UNIT_PATH"
    systemctl daemon-reload

    echo "Installed ${UNIT_PATH}"
    echo "  user: ${TARGET_USER}"
    echo "  node: ${NODE_BIN}"
    echo "  dir:  ${BOT_DIR}"

    if [ ${#PROBLEMS[@]} -eq 0 ]; then
        systemctl enable --now "$SERVICE_NAME"
        echo "Service enabled and started. Logs: journalctl -u ${SERVICE_NAME} -f"
    else
        systemctl enable "$SERVICE_NAME"
        echo "Service enabled (it will start at boot) but NOT started, because:"
        for p in "${PROBLEMS[@]}"; do echo "  - $p"; done
        echo "When fixed: sudo systemctl start ${SERVICE_NAME}"
    fi
}

case "$ACTION" in
    install)   install_service ;;
    uninstall) uninstall ;;
    *)         usage ;;
esac
