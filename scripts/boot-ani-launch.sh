#!/usr/bin/env bash
# boot-ani launch wrapper executed by greetd under Wayland (cage + WebKitGTK).
# Installed path: /usr/local/libexec/boot-ani-launch

# Security: Clear dangerous environment variables to prevent privilege escalation
# and library injection attacks when running as a greeter (potential setuid context)
unset LD_PRELOAD
unset LD_LIBRARY_PATH
unset PYTHONPATH
unset PERL5LIB
unset BASH_ENV

CONFIG_PATH="/etc/boot-ani/config.json"
ASSETS_DIR="/opt/boot-ani"
HOST_SCRIPT="/opt/boot-ani/greeter/boot_ani_host.py"
PYTHON_BIN="/usr/bin/python3"
AGREETY_BIN="/usr/bin/agreety"
GNOME_SESSION_BIN="/usr/bin/gnome-session"

# Security: Use system log directory instead of world-writable /tmp
# to prevent symlink attacks and unauthorized log tampering
LOG_FILE="/var/log/boot-ani.log"
LOG_MAX_SIZE=$((10 * 1024 * 1024))  # 10MB rotation threshold

# Attempt to initialize secure log file with proper permissions
if [[ -w "$LOG_FILE" ]] || : >>"$LOG_FILE" 2>/dev/null; then
  # Set restrictive permissions: owner read/write, group read, no world access
  chmod 0640 "$LOG_FILE" 2>/dev/null || true
  # Attempt to set ownership to root:adm (standard for system logs)
  chown root:adm "$LOG_FILE" 2>/dev/null || true

  # Log rotation: if file exceeds 10MB, rotate it
  if [[ -f "$LOG_FILE" ]]; then
    LOG_SIZE=$(stat -c%s "$LOG_FILE" 2>/dev/null || echo 0)
    if [[ "$LOG_SIZE" -gt "$LOG_MAX_SIZE" ]]; then
      mv "$LOG_FILE" "${LOG_FILE}.old" 2>/dev/null || true
      : >"$LOG_FILE"
      chmod 0640 "$LOG_FILE" 2>/dev/null || true
      chown root:adm "$LOG_FILE" 2>/dev/null || true
    fi
  fi
else
  # Fallback: insufficient permissions for /var/log, use user-specific temp file
  LOG_FILE="/tmp/boot-ani-$(id -u).log"
  if ! : >>"$LOG_FILE" 2>/dev/null; then
    LOG_FILE="/dev/null"
  else
    chmod 0600 "$LOG_FILE" 2>/dev/null || true
  fi
fi

log_msg() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'unknown-time')" "$*" >>"$LOG_FILE" 2>/dev/null || true
}

fallback_login() {
  local reason="$1"
  log_msg "FALLBACK: ${reason}"

  local agreety_exec=""
  if [[ -x "$AGREETY_BIN" ]]; then
    agreety_exec="$AGREETY_BIN"
  elif command -v agreety >/dev/null 2>&1; then
    agreety_exec="$(command -v agreety)"
  fi

  if [[ -n "$agreety_exec" ]]; then
    log_msg "Executing fallback greeter: ${agreety_exec} --cmd ${GNOME_SESSION_BIN}"
    exec "$agreety_exec" --cmd "$GNOME_SESSION_BIN"
  fi

  cat <<EOF >&2
[boot-ani-launch] ${reason}
[boot-ani-launch] agreety not found. Press Ctrl+Alt+F3 to switch to TTY3 and run:
  sudo systemctl disable greetd && sudo systemctl enable --now --force gdm.service
EOF
  log_msg "agreety unavailable; falling back to /bin/bash"
  exec /bin/bash
}

# 1. Check introEnabled in /etc/boot-ani/config.json (default true on missing/invalid)
INTRO_ENABLED="true"
if [[ -r "$CONFIG_PATH" ]] && command -v python3 >/dev/null 2>&1; then
  PARSED_INTRO="$(python3 -c '
import json
try:
    with open("/etc/boot-ani/config.json", "r", encoding="utf-8") as f:
        data = json.load(f)
    val = data.get("introEnabled", True) if isinstance(data, dict) else True
    print("false" if val is False else "true")
except Exception:
    print("true")
' 2>/dev/null || echo "true")"
  if [[ "$PARSED_INTRO" == "false" ]]; then
    INTRO_ENABLED="false"
  fi
fi

if [[ "$INTRO_ENABLED" == "false" ]]; then
  fallback_login "introEnabled is false in ${CONFIG_PATH}; bypassing boot-ani"
fi

# 2. Wayland environment setup for Intel + NVIDIA hybrid graphics
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export GDK_BACKEND=wayland
export WLR_NO_HARDWARE_CURSORS=1

# 🔒 安全修复: 过滤环境变量日志，避免记录敏感信息
log_filtered_env() {
  # 仅记录关键环境变量的存在性，不记录完整路径
  local home_status="not set"
  local user_status="not set"
  local xdg_status="not set"

  [[ -n "${HOME:-}" ]] && home_status="set"
  [[ -n "${USER:-}" ]] && user_status="set"
  [[ -n "${XDG_RUNTIME_DIR:-}" ]] && xdg_status="set"

  log_msg "Environment check: HOME=${home_status}, USER=${user_status}, XDG_RUNTIME_DIR=${xdg_status}"
}

log_filtered_env

# Security: Validate and securely configure XDG_RUNTIME_DIR
if [[ -z "${XDG_RUNTIME_DIR:-}" ]]; then
  USER_UID=$(id -u)

  # Only allow standard XDG_RUNTIME_DIR patterns to prevent directory traversal
  # Pattern 1: /run/user/UID (standard systemd location)
  # Pattern 2: /tmp/greeter-runtime-UID (fallback for greetd context)
  CANDIDATE_DIR="/run/user/${USER_UID}"

  if [[ ! -d "/run/user" ]]; then
    # Fallback to /tmp only if /run/user doesn't exist
    CANDIDATE_DIR="/tmp/greeter-runtime-${USER_UID}"
  fi

  export XDG_RUNTIME_DIR="$CANDIDATE_DIR"
  # 🔒 安全修复: 只记录路径设置成功，不记录完整路径
  log_msg "SECURITY: XDG_RUNTIME_DIR not set, configured to safe default location"
else
  # Validate existing XDG_RUNTIME_DIR to prevent path injection attacks
  USER_UID=$(id -u)
  VALID_PATTERN='^(/run/user/|/tmp/greeter-runtime-)'"${USER_UID}"'$'

  if [[ ! "$XDG_RUNTIME_DIR" =~ $VALID_PATTERN ]]; then
    # 🔒 安全修复: 警告可疑路径但不记录具体内容（可能包含攻击载荷）
    log_msg "SECURITY WARNING: XDG_RUNTIME_DIR has suspicious pattern (filtered for security)"
    log_msg "SECURITY: Resetting to safe default"

    if [[ -d "/run/user" ]]; then
      export XDG_RUNTIME_DIR="/run/user/${USER_UID}"
    else
      export XDG_RUNTIME_DIR="/tmp/greeter-runtime-${USER_UID}"
    fi
  else
    # 🔒 安全修复: 验证通过只记录成功状态，不记录路径
    log_msg "SECURITY: XDG_RUNTIME_DIR validation passed"
  fi
fi

# Security: Safely create XDG_RUNTIME_DIR with TOCTOU protection
if [[ ! -e "$XDG_RUNTIME_DIR" ]]; then
  # Directory doesn't exist, create it with restrictive permissions
  if mkdir -m 0700 "$XDG_RUNTIME_DIR" 2>/dev/null; then
    # 🔒 安全修复: 只记录操作成功，不记录路径
    log_msg "SECURITY: Created XDG_RUNTIME_DIR with mode 0700"
  else
    log_msg "SECURITY ERROR: Failed to create XDG_RUNTIME_DIR"
    fallback_login "Cannot create secure XDG_RUNTIME_DIR"
  fi
elif [[ -L "$XDG_RUNTIME_DIR" ]]; then
  # Security: Detect symlink attack - abort if XDG_RUNTIME_DIR is a symlink
  # 🔒 安全修复: 警告攻击但不记录路径（可能指向敏感位置）
  log_msg "SECURITY ALERT: XDG_RUNTIME_DIR is a symlink (potential attack detected)"
  fallback_login "XDG_RUNTIME_DIR symlink attack detected"
elif [[ -d "$XDG_RUNTIME_DIR" ]]; then
  # Directory exists, verify ownership and fix permissions
  CURRENT_UID=$(id -u)
  DIR_OWNER=$(stat -c '%u' "$XDG_RUNTIME_DIR" 2>/dev/null || echo "unknown")

  if [[ "$DIR_OWNER" != "$CURRENT_UID" ]]; then
    # Security: Ownership mismatch detected (possible TOCTOU attack)
    log_msg "SECURITY ALERT: XDG_RUNTIME_DIR owner mismatch. Expected UID ${CURRENT_UID}, found ${DIR_OWNER}"
    fallback_login "XDG_RUNTIME_DIR ownership verification failed"
  fi

  # Set/verify restrictive permissions
  if chmod 0700 "$XDG_RUNTIME_DIR" 2>/dev/null; then
    log_msg "SECURITY: Verified/set XDG_RUNTIME_DIR permissions to 0700"
  else
    log_msg "SECURITY WARNING: Cannot set permissions on XDG_RUNTIME_DIR"
  fi
else
  # Path exists but is not a directory (file, device, etc.)
  # 🔒 安全修复: 警告异常但不记录路径
  log_msg "SECURITY ALERT: XDG_RUNTIME_DIR exists but is not a directory"
  fallback_login "XDG_RUNTIME_DIR is not a valid directory"
fi

# 3. Preflight executable checks
CAGE_BIN="$(command -v cage || true)"
if [[ -z "$CAGE_BIN" || ! -x "$CAGE_BIN" ]]; then
  fallback_login "cage binary not found or not executable"
fi

if [[ ! -x "$PYTHON_BIN" ]]; then
  PYTHON_BIN="$(command -v python3 || true)"
  if [[ -z "$PYTHON_BIN" || ! -x "$PYTHON_BIN" ]]; then
    fallback_login "python3 binary not found"
  fi
fi

if [[ ! -f "$HOST_SCRIPT" ]]; then
  fallback_login "greeter host script missing: ${HOST_SCRIPT}"
fi

# 4. Launch cage + WebKitGTK greeter host
# 🔒 安全修复: 只记录正在启动，不记录完整的 XDG_RUNTIME_DIR 路径
log_msg "Launching cage with greeter host script (XDG_RUNTIME_DIR configured)"
set +e
"$CAGE_BIN" -s -- "$PYTHON_BIN" "$HOST_SCRIPT" \
  --production \
  --config "$CONFIG_PATH" \
  --assets "$ASSETS_DIR" >>"$LOG_FILE" 2>&1
EXIT_CODE=$?
set -e

log_msg "cage exited with status ${EXIT_CODE}"

if [[ "$EXIT_CODE" -ne 0 ]]; then
  fallback_login "cage or boot_ani_host.py exited abnormally with code ${EXIT_CODE}"
fi

exit 0
