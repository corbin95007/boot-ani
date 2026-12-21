#!/usr/bin/env bash
# Installer for Ubuntu boot-ani (greetd + cage + WebKitGTK).
# Must be run with sudo (except in --dry-run inspection mode).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd -P)"

OPT_DIR="/opt/boot-ani"
ETC_DIR="/etc/boot-ani"
LIBEXEC_DIR="/usr/local/libexec"
POLKIT_DIR="/usr/share/polkit-1/actions"
GREETD_CONF="/etc/greetd/config.toml"
GREETD_BACKUP="/etc/greetd/config.toml.boot-ani-backup"
PAM_GREETD="/etc/pam.d/greetd"
PAM_BACKUP="/etc/pam.d/greetd.boot-ani-backup"

DRY_RUN="false"

usage() {
  cat <<'EOF'
Usage: sudo ./scripts/install-greeter.sh [options]

Options:
  --dry-run    Print actions that would be performed without modifying the system
  -h, --help   Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

log_step() {
  printf '[install-greeter] %s\n' "$*"
}

run_cmd() {
  if [[ "$DRY_RUN" == "true" ]]; then
    printf '[DRY-RUN] %s\n' "$*"
  else
    "$@"
  fi
}

if [[ "$DRY_RUN" == "false" && "$(id -u)" -ne 0 ]]; then
  echo "Error: install-greeter.sh must be run with sudo (or pass --dry-run to preview)." >&2
  exit 1
fi

if [[ "$DRY_RUN" == "true" ]]; then
  log_step "Running in --dry-run mode; no system files or services will be modified."
fi

# 1. OS & apt-get verification
if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ "${ID:-}" != "ubuntu" && "${ID_LIKE:-}" != *"ubuntu"* ]]; then
    echo "Warning: Detected OS '${ID:-unknown}', expected Ubuntu. Continuing anyway..." >&2
  fi
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "Error: apt-get not found. This installer requires Ubuntu/Debian apt-get." >&2
  exit 1
fi

# 2. Check and install required packages
is_pkg_installed() {
  local pkg="$1"
  dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed"
}

BASE_PKGS=(greetd cage rsync python3)
MISSING_BASE=()
for pkg in "${BASE_PKGS[@]}"; do
  if ! is_pkg_installed "$pkg"; then
    MISSING_BASE+=("$pkg")
  fi
done

NEED_WEBKIT="false"
if ! is_pkg_installed "gir1.2-webkit-6.0"; then
  NEED_WEBKIT="true"
fi

if [[ ${#MISSING_BASE[@]} -gt 0 || "$NEED_WEBKIT" == "true" ]]; then
  log_step "Updating apt package index and installing missing dependencies..."
  run_cmd apt-get update
  if [[ ${#MISSING_BASE[@]} -gt 0 ]]; then
    run_cmd apt-get install -y "${MISSING_BASE[@]}"
  fi
  if [[ "$NEED_WEBKIT" == "true" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "[DRY-RUN] apt-get install -y gir1.2-webkit-6.0 (fallback to gir1.2-webkit2-4.1 if unavailable)"
    else
      if ! apt-get install -y gir1.2-webkit-6.0; then
        echo "Warning: Failed to install gir1.2-webkit-6.0; checking fallback gir1.2-webkit2-4.1..." >&2
        if is_pkg_installed "gir1.2-webkit2-4.1"; then
          log_step "Using already-installed gir1.2-webkit2-4.1."
        else
          apt-get install -y gir1.2-webkit2-4.1
        fi
      fi
    fi
  fi
else
  log_step "All required apt packages are already installed."
fi

# 3. Verify project runtime sources
REQUIRED_ITEMS=(index.html config.json assets src greeter boot-ani greeter/tui_render.py greeter/tui_image.py greeter/tui_settings.py)
for item in "${REQUIRED_ITEMS[@]}"; do
  if [[ ! -e "${PROJECT_DIR}/${item}" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      echo "[DRY-RUN WARNING] Missing expected runtime path: ${PROJECT_DIR}/${item}" >&2
    else
      echo "Error: Missing required runtime path: ${PROJECT_DIR}/${item}" >&2
      exit 1
    fi
  fi
done

# 4. Sync runtime files to /opt/boot-ani/
log_step "Syncing runtime files to ${OPT_DIR}/..."
run_cmd install -d -m 0755 "$OPT_DIR"

RSYNC_ARGS=(
  -a
  --delete
  --exclude=node_modules
  --exclude=backups
  --exclude=_archive
  --exclude=legacy-v2
  --exclude=kdenlive-media
  --exclude=shots-studio
  --exclude=*.mp4
  --exclude=*.kdenlive
  --exclude=docs
)

# 🔒 安全修复: 使用 -- 分隔选项和参数，防止参数注入
run_cmd rsync "${RSYNC_ARGS[@]}" -- \
  "${PROJECT_DIR}/index.html" \
  "${PROJECT_DIR}/config.json" \
  "${PROJECT_DIR}/boot-ani" \
  "${PROJECT_DIR}/assets" \
  "${PROJECT_DIR}/src" \
  "${PROJECT_DIR}/greeter" \
  "${OPT_DIR}/"

# 🔒 安全修复: 严格权限加固 - greeter 目录限制为 750
run_cmd chmod -R a+rX "$OPT_DIR"
run_cmd chmod 0750 "${OPT_DIR}/greeter"
# 🔒 安全修复: 设置 greeter 目录属组为 _greetd，确保服务进程有权限访问
if [[ "$DRY_RUN" == "true" ]]; then
  printf '[DRY-RUN] chown -R root:_greetd %s (if _greetd group exists)\n' "${OPT_DIR}/greeter"
else
  if getent group _greetd >/dev/null 2>&1; then
    chown -R root:_greetd "${OPT_DIR}/greeter" || {
      echo "Warning: Failed to set group ownership to _greetd on greeter directory, keeping default" >&2
    }
  else
    echo "Note: Group _greetd does not exist yet, greeter directory will use default ownership" >&2
  fi
fi
run_cmd chmod 0755 "${OPT_DIR}/boot-ani"

# 5. Install /etc/boot-ani/config.json with restricted permissions
log_step "Installing configuration to ${ETC_DIR}/config.json..."
run_cmd install -d -m 0755 "$ETC_DIR"

# 🔒 安全修复: 配置文件权限加固 - 使用 0640 root:_greetd
if [[ "$DRY_RUN" == "true" ]]; then
  printf '[DRY-RUN] install -m 0644 %s %s\n' "${PROJECT_DIR}/config.json" "${ETC_DIR}/config.json"
  printf '[DRY-RUN] chmod 0640 %s && chown root:_greetd %s\n' "${ETC_DIR}/config.json" "${ETC_DIR}/config.json"
else
  install -m 0644 "${PROJECT_DIR}/config.json" "${ETC_DIR}/config.json"
  chmod 0640 "${ETC_DIR}/config.json"
  if getent group _greetd >/dev/null 2>&1; then
    chown root:_greetd "${ETC_DIR}/config.json" || {
      echo "Warning: Failed to set group ownership to _greetd, using root only" >&2
      chown root:root "${ETC_DIR}/config.json"
    }
  else
    echo "Note: Group _greetd does not exist yet, using root:root" >&2
    chown root:root "${ETC_DIR}/config.json"
  fi
fi

# 6. Install wrapper scripts, boot-ani CLI symlink, and PolicyKit action
log_step "Installing launch wrapper, control utility, boot-ani symlink, and PolicyKit policy..."
run_cmd install -d -m 0755 "$LIBEXEC_DIR" "$POLKIT_DIR" /usr/local/bin
run_cmd install -m 0755 "${SCRIPT_DIR}/boot-ani-launch.sh" "${LIBEXEC_DIR}/boot-ani-launch"
run_cmd install -m 0755 "${SCRIPT_DIR}/boot-ani-ctl.sh" "${LIBEXEC_DIR}/boot-ani-ctl"
run_cmd ln -sfn "${OPT_DIR}/boot-ani" /usr/local/bin/boot-ani
run_cmd install -m 0644 "${SCRIPT_DIR}/local.boot-ani.policy" "${POLKIT_DIR}/local.boot-ani.policy"

# 7. Detect greetd user and configure /etc/greetd/config.toml
GREETER_USER="_greetd"
if id -u _greetd >/dev/null 2>&1; then
  GREETER_USER="_greetd"
elif id -u greeter >/dev/null 2>&1; then
  GREETER_USER="greeter"
else
  log_step "Note: Neither _greetd nor greeter user exists yet; defaulting config user to _greetd."
fi
log_step "Using greetd service user: ${GREETER_USER}"

run_cmd install -d -m 0755 /etc/greetd
if [[ -f "$GREETD_CONF" && ! -f "$GREETD_BACKUP" ]]; then
  log_step "Backing up existing ${GREETD_CONF} to ${GREETD_BACKUP}..."
  run_cmd cp -a "$GREETD_CONF" "$GREETD_BACKUP"
fi

log_step "Writing ${GREETD_CONF}..."
if [[ "$DRY_RUN" == "true" ]]; then
  cat <<EOF
[DRY-RUN] Write ${GREETD_CONF}:
[terminal]
vt = 1

[default_session]
command = "${LIBEXEC_DIR}/boot-ani-launch"
user = "${GREETER_USER}"
EOF
else
  cat > "$GREETD_CONF" <<EOF
[terminal]
vt = 1

[default_session]
command = "${LIBEXEC_DIR}/boot-ani-launch"
user = "${GREETER_USER}"
EOF
  chmod 0644 "$GREETD_CONF"
fi

# Add greeter user to video, render, audio groups if they exist
for grp in video render audio; do
  if getent group "$grp" >/dev/null 2>&1; then
    if id -u "$GREETER_USER" >/dev/null 2>&1; then
      log_step "Adding ${GREETER_USER} to group ${grp}..."
      run_cmd usermod -aG "$grp" "$GREETER_USER"
    elif [[ "$DRY_RUN" == "true" ]]; then
      echo "[DRY-RUN] usermod -aG ${grp} ${GREETER_USER} (once ${GREETER_USER} exists)"
    fi
  fi
done

# 8. Ensure /etc/pam.d/greetd includes pam_gnome_keyring.so and pam_systemd.so
log_step "Checking ${PAM_GREETD} for gnome-keyring and systemd PAM entries..."
if [[ "$DRY_RUN" == "true" ]]; then
  echo "[DRY-RUN] Ensure ${PAM_GREETD} contains:"
  echo "  -auth       optional     pam_gnome_keyring.so"
  echo "  -session    optional     pam_gnome_keyring.so auto_start"
  echo "  -session    optional     pam_systemd.so"
else
  if [[ ! -f "$PAM_GREETD" ]]; then
    cat > "$PAM_GREETD" <<'EOF'
#%PAM-1.0
auth       include      system-local-login
account    include      system-local-login
session    include      system-local-login
password   include      system-local-login
EOF
    chmod 0644 "$PAM_GREETD"
  elif [[ ! -f "$PAM_BACKUP" ]]; then
    cp -a "$PAM_GREETD" "$PAM_BACKUP"
  fi

  if ! grep -qE '^\s*-?auth\s+.*pam_gnome_keyring\.so' "$PAM_GREETD"; then
    printf '%s\n' '-auth       optional     pam_gnome_keyring.so' >> "$PAM_GREETD"
  fi
  if ! grep -qE '^\s*-?session\s+.*pam_gnome_keyring\.so' "$PAM_GREETD"; then
    printf '%s\n' '-session    optional     pam_gnome_keyring.so auto_start' >> "$PAM_GREETD"
  fi
  if ! grep -qE '^\s*-?session\s+.*pam_systemd\.so' "$PAM_GREETD"; then
    printf '%s\n' '-session    optional     pam_systemd.so' >> "$PAM_GREETD"
  fi
fi

# 8.5. Install systemd security hardening drop-in configuration
log_step "Installing systemd security hardening configuration..."
SYSTEMD_DROPIN_DIR="/etc/systemd/system/greetd.service.d"
HARDENING_CONF="${SYSTEMD_DROPIN_DIR}/boot-ani-hardening.conf"
HARDENING_SOURCE="${PROJECT_DIR}/systemd/greetd.service.d/boot-ani-hardening.conf"

if [[ -f "$HARDENING_SOURCE" ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[DRY-RUN] mkdir -p ${SYSTEMD_DROPIN_DIR}"
    echo "[DRY-RUN] install -m 0644 ${HARDENING_SOURCE} ${HARDENING_CONF}"
    echo "[DRY-RUN] systemctl daemon-reload"
  else
    run_cmd install -d -m 0755 "$SYSTEMD_DROPIN_DIR"
    run_cmd install -m 0644 "$HARDENING_SOURCE" "$HARDENING_CONF"
    log_step "✓ Systemd drop-in configuration installed at ${HARDENING_CONF}"
    log_step "  (Service timeouts, restart limits, and journal logging configured)"
  fi
else
  log_step "⚠ Warning: ${HARDENING_SOURCE} not found, skipping systemd hardening"
  log_step "  Copy systemd/greetd.service.d/boot-ani-hardening.conf to ${HARDENING_CONF} manually if needed"
fi

# 9. Apply initial display manager state from config.json (introEnabled)
INTRO_ENABLED="$(python3 - "${PROJECT_DIR}/config.json" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        val = json.load(f).get("introEnabled", True)
    print("false" if val is False else "true")
except Exception:
    print("true")
PY
)"

detect_gdm_unit() {
  local candidate load_state id
  for candidate in gdm.service gdm3.service; do
    load_state="$(systemctl show -p LoadState --value "$candidate" 2>/dev/null || true)"
    id="$(systemctl show -p Id --value "$candidate" 2>/dev/null || true)"
    if [[ "$load_state" == "loaded" && -n "$id" ]]; then
      printf '%s\n' "$id"
      return 0
    fi
  done
  local unit_file
  for unit_file in \
    /usr/lib/systemd/system/gdm.service \
    /lib/systemd/system/gdm.service \
    /usr/lib/systemd/system/gdm3.service \
    /lib/systemd/system/gdm3.service; do
    if [[ -e "$unit_file" ]]; then
      basename "$(readlink -f "$unit_file")"
      return 0
    fi
  done
  printf 'gdm.service\n'
}

GDM_UNIT="$(detect_gdm_unit)"

if [[ "$INTRO_ENABLED" == "true" ]]; then
  log_step "introEnabled=true -> enabling greetd via boot-ani-ctl..."
  run_cmd "${LIBEXEC_DIR}/boot-ani-ctl" enable
else
  log_step "introEnabled=false -> keeping ${GDM_UNIT} enabled via boot-ani-ctl..."
  run_cmd "${LIBEXEC_DIR}/boot-ani-ctl" disable
fi

if [[ "$DRY_RUN" == "true" ]]; then
  echo ""
  echo "[DRY-RUN] Detected primary GDM unit: ${GDM_UNIT}"
  echo "[DRY-RUN] Preview complete. No files or systemd services were modified."
  exit 0
fi

# Reload systemd daemon to apply hardening configuration
log_step "Reloading systemd daemon to apply security hardening..."
run_cmd systemctl daemon-reload

cat <<EOF

======================================================================
boot-ani installation complete.

Verification:
  1. Check status:
     sudo /usr/local/libexec/boot-ani-ctl status
  2. Verify systemd drop-in configuration (optional):
     sudo systemctl show greetd.service | grep -E "TimeoutStartSec|Restart|SyslogIdentifier"
  3. Open TUI settings console (from project dir or anywhere in PATH):
     ./boot-ani   # or: boot-ani
  4. Reboot to test the greetd + cage + WebKitGTK boot greeter.
  5. Inspect runtime logs if needed:
     sudo cat /var/log/boot-ani.log   # fallback: /tmp/boot-ani-<uid>.log

Emergency TTY Fallback (Ctrl+Alt+F3):
  If the graphical greeter fails to display or login is blocked, switch
  to TTY3 (Ctrl+Alt+F3), log in, and restore Ubuntu's default GDM:
     sudo systemctl disable greetd && sudo systemctl enable --now --force ${GDM_UNIT}
======================================================================
EOF
