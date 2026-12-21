#!/usr/bin/env bash
# Uninstaller for Ubuntu boot-ani.
# Restores native Ubuntu GDM and removes installed system files while preserving the project directory.

set -euo pipefail

OPT_DIR="/opt/boot-ani"
ETC_DIR="/etc/boot-ani"
GREETD_CONF="/etc/greetd/config.toml"
GREETD_BACKUP="/etc/greetd/config.toml.boot-ani-backup"
PAM_GREETD="/etc/pam.d/greetd"
PAM_BACKUP="/etc/pam.d/greetd.boot-ani-backup"
DEFAULT_DM_FILE="/etc/X11/default-display-manager"
DEFAULT_DM_BACKUP="/etc/X11/default-display-manager.boot-ani-backup"
POLKIT_FILE="/usr/share/polkit-1/actions/local.boot-ani.policy"
LAUNCH_BIN="/usr/local/libexec/boot-ani-launch"
CTL_BIN="/usr/local/libexec/boot-ani-ctl"
BOOT_ANI_BIN="/usr/local/bin/boot-ani"

STOP_NOW="false"

usage() {
  cat <<'EOF'
Usage: sudo ./scripts/uninstall-greeter.sh [options]

Options:
  --stop-now   Also run `systemctl stop greetd.service` immediately
               (use only from a non-graphical TTY/SSH session)
  -h, --help   Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stop-now)
      STOP_NOW="true"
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

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Error: uninstall-greeter.sh must be run with sudo." >&2
  exit 1
fi

log_step() {
  printf '[uninstall-greeter] %s\n' "$*"
}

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

# 1. Disable greetd and restore primary GDM unit (gdm.service on Ubuntu 26.04, gdm3.service on older releases)
GDM_UNIT="$(detect_gdm_unit)"
log_step "Disabling greetd.service and enabling ${GDM_UNIT}..."
systemctl disable greetd.service >/dev/null 2>&1 || true
systemctl enable --force "$GDM_UNIT"

# 2. Restore backed up configuration files
if [[ -f "$GREETD_BACKUP" ]]; then
  log_step "Restoring ${GREETD_CONF} from ${GREETD_BACKUP}..."
  mv -f "$GREETD_BACKUP" "$GREETD_CONF"
fi

if [[ -f "$PAM_BACKUP" ]]; then
  log_step "Restoring ${PAM_GREETD} from ${PAM_BACKUP}..."
  mv -f "$PAM_BACKUP" "$PAM_GREETD"
fi

if [[ -f "$DEFAULT_DM_BACKUP" ]]; then
  log_step "Restoring ${DEFAULT_DM_FILE} from ${DEFAULT_DM_BACKUP}..."
  mv -f "$DEFAULT_DM_BACKUP" "$DEFAULT_DM_FILE"
elif [[ -x /usr/sbin/gdm3 ]]; then
  printf '/usr/sbin/gdm3\n' > "$DEFAULT_DM_FILE"
fi

# 3. Remove installed runtime, config, wrapper scripts, CLI symlink, and PolicyKit policy
log_step "Removing installed system files..."
rm -rf "$OPT_DIR" "$ETC_DIR"
rm -f "$LAUNCH_BIN" "$CTL_BIN" "$POLKIT_FILE" "$BOOT_ANI_BIN"

# Remove boot-ani hardening drop-in configuration
HARDENING_CONF="/etc/systemd/system/greetd.service.d/boot-ani-hardening.conf"
if [[ -f "$HARDENING_CONF" ]]; then
  log_step "Removing ${HARDENING_CONF}..."
  rm -f "$HARDENING_CONF"
  rmdir /etc/systemd/system/greetd.service.d 2>/dev/null || true
  systemctl daemon-reload
fi

# 4. Stop greetd safely if not inside an active graphical session (or if --stop-now)
if systemctl is-active --quiet greetd.service 2>/dev/null; then
  if [[ "$STOP_NOW" == "true" || ( -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ) ]]; then
    log_step "Stopping greetd.service..."
    systemctl stop greetd.service || true
  else
    log_step "Skipping immediate 'systemctl stop greetd.service' because a graphical session is active."
    log_step "GDM is enabled (${GDM_UNIT}) and will take over on next reboot (or run 'sudo systemctl stop greetd && sudo systemctl start ${GDM_UNIT}' from TTY3)."
  fi
fi

log_step "Uninstall complete. Project working directory was preserved."
