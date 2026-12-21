#!/usr/bin/env bash
# boot-ani system control utility (via pkexec or sudo).
# Installed path: /usr/local/libexec/boot-ani-ctl

set -euo pipefail

OPT_DIR="/opt/boot-ani"
ETC_DIR="/etc/boot-ani"
ETC_CONFIG="${ETC_DIR}/config.json"
GREETD_CONFIG="/etc/greetd/config.toml"
LAUNCH_BIN="/usr/local/libexec/boot-ani-launch"
DEFAULT_DM_FILE="/etc/X11/default-display-manager"
DEFAULT_DM_BACKUP="/etc/X11/default-display-manager.boot-ani-backup"

usage() {
  cat <<'EOF'
Usage: boot-ani-ctl <command> [options]

Commands:
  status                        Output JSON status of greeter and display managers
  enable                        Enable greetd + boot-ani and disable GDM
  disable                       Disable greetd and restore native Ubuntu GDM
  sync <project_dir> [--apply-dm]
                                Sync config.json and avatar assets from project_dir
                                Optionally apply introEnabled DM state with --apply-dm
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Error: boot-ani-ctl must be run as root (use pkexec or sudo)." >&2
  exit 1
fi

set_config_intro_enabled() {
  local value="$1"
  local target_cfg="$ETC_CONFIG"

  if [[ ! -f "$target_cfg" ]]; then
    install -d -m 0755 "$ETC_DIR"
    if [[ -f "${OPT_DIR}/config.json" ]]; then
      install -m 0644 "${OPT_DIR}/config.json" "$target_cfg"
    else
      printf '{}\n' > "$target_cfg"
      chmod 0644 "$target_cfg"
    fi
  fi

  python3 - "$target_cfg" "$value" <<'PY'
import json
import os
import sys
import tempfile

cfg_path = sys.argv[1]
enabled = sys.argv[2].lower() == "true"

try:
    with open(cfg_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        data = {}
except Exception:
    data = {}

data["introEnabled"] = enabled

# 🔒 安全修复: 使用 tempfile.mkstemp() 防止竞态条件
cfg_dir = os.path.dirname(cfg_path)
fd, tmp_path = tempfile.mkstemp(
    dir=cfg_dir if cfg_dir else ".",
    prefix=".config.tmp.",
    suffix=".json"
)
try:
    # fd 已经以 0600 创建，写入后设置最终权限
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.chmod(tmp_path, 0o644)
    os.replace(tmp_path, cfg_path)
except Exception:
    # 清理临时文件
    try:
        os.unlink(tmp_path)
    except OSError:
        pass
    raise
PY
}

read_config_intro_enabled() {
  local cfg_path="${1:-$ETC_CONFIG}"
  if [[ ! -r "$cfg_path" ]]; then
    echo "false"
    return
  fi
  python3 - "$cfg_path" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    val = data.get("introEnabled", True) if isinstance(data, dict) else True
    print("false" if val is False else "true")
except Exception:
    print("false")
PY
}

update_default_dm_file() {
  local mode="$1"

  # 🔒 安全修复: 检查目标文件不是符号链接
  if [[ -L "$DEFAULT_DM_FILE" ]]; then
    echo "Error: $DEFAULT_DM_FILE is a symbolic link" >&2
    exit 1
  fi

  if [[ "$mode" == "greetd" ]]; then
    if [[ -f "$DEFAULT_DM_FILE" && ! -f "$DEFAULT_DM_BACKUP" ]]; then
      cp -a "$DEFAULT_DM_FILE" "$DEFAULT_DM_BACKUP"
    fi
    local greetd_bin
    greetd_bin="$(command -v greetd || echo '/usr/sbin/greetd')"

    # 验证 greetd_bin 是绝对路径且可执行
    if [[ ! "$greetd_bin" =~ ^/ ]] || [[ ! -x "$greetd_bin" ]]; then
      echo "Error: Invalid greetd binary path: ${greetd_bin}" >&2
      exit 1
    fi

    # 使用临时文件 + 原子替换
    local temp_file
    temp_file=$(mktemp "${DEFAULT_DM_FILE}.XXXXXX")
    cat > "$temp_file" <<EOF
# Managed by boot-ani-ctl: greetd active (original backed up at ${DEFAULT_DM_BACKUP})
${greetd_bin}
EOF
    chmod 0644 "$temp_file"
    mv -f "$temp_file" "$DEFAULT_DM_FILE"
  elif [[ "$mode" == "gdm3" ]]; then
    if [[ -f "$DEFAULT_DM_BACKUP" ]]; then
      cp -a "$DEFAULT_DM_BACKUP" "$DEFAULT_DM_FILE"
      chmod 0644 "$DEFAULT_DM_FILE"
    elif [[ -x /usr/sbin/gdm3 ]]; then
      local temp_file
      temp_file=$(mktemp "${DEFAULT_DM_FILE}.XXXXXX")
      printf '/usr/sbin/gdm3\n' > "$temp_file"
      chmod 0644 "$temp_file"
      mv -f "$temp_file" "$DEFAULT_DM_FILE"
    fi
  fi
}

detect_gdm_unit() {
  local candidate load_state id
  for candidate in gdm.service gdm3.service; do
    # 🔒 安全修复: systemctl 失败时记录而非静默忽略
    load_state="$(systemctl show -p LoadState --value "$candidate" 2>/dev/null)" || {
      echo "Warning: Failed to query LoadState for ${candidate}" >&2
      load_state=""
    }
    id="$(systemctl show -p Id --value "$candidate" 2>/dev/null)" || {
      id=""
    }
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

get_display_manager_target() {
  local dm_link="/etc/systemd/system/display-manager.service"
  if [[ -L "$dm_link" || -e "$dm_link" ]]; then
    readlink -f "$dm_link" 2>/dev/null || true
  fi
}

is_dm_unit_enabled() {
  local unit="$1"
  local match_re="$2"
  local state dm_target dm_base
  state="$(systemctl is-enabled "$unit" 2>/dev/null || true)"
  state="${state%%$'\n'*}"
  case "$state" in
    enabled|enabled-runtime)
      return 0
      ;;
    masked|masked-runtime|not-found)
      return 1
      ;;
  esac
  dm_target="$(get_display_manager_target)"
  if [[ -n "$dm_target" ]]; then
    dm_base="$(basename "$dm_target")"
    if [[ "$dm_base" =~ $match_re ]]; then
      return 0
    fi
  fi
  return 1
}

cmd_status() {
  local installed="false"
  local greetd_enabled="false"
  local gdm3_enabled="false"
  local intro_enabled="false"
  local active_dm="unknown"
  local gdm_unit
  gdm_unit="$(detect_gdm_unit)"

  if [[ -d "$OPT_DIR" && -f "${OPT_DIR}/greeter/boot_ani_host.py" && -x "$LAUNCH_BIN" && -f "$GREETD_CONFIG" ]]; then
    installed="true"
  fi

  if is_dm_unit_enabled "greetd.service" '^greetd\.service$'; then
    greetd_enabled="true"
  fi

  if is_dm_unit_enabled "$gdm_unit" '^gdm3?\.service$'; then
    gdm3_enabled="true"
  fi

  if [[ -r "$ETC_CONFIG" ]]; then
    intro_enabled="$(read_config_intro_enabled "$ETC_CONFIG")"
  fi

  if systemctl is-active --quiet greetd.service 2>/dev/null; then
    active_dm="greetd"
  elif systemctl is-active --quiet "$gdm_unit" 2>/dev/null \
    || systemctl is-active --quiet gdm3.service 2>/dev/null \
    || systemctl is-active --quiet gdm.service 2>/dev/null; then
    active_dm="gdm3"
  elif [[ -L /etc/systemd/system/display-manager.service ]]; then
    local dm_target
    dm_target="$(get_display_manager_target)"
    case "$dm_target" in
      *greetd*) active_dm="greetd" ;;
      *gdm*) active_dm="gdm3" ;;
      *) active_dm="unknown" ;;
    esac
  elif [[ "$greetd_enabled" == "true" ]]; then
    active_dm="greetd"
  elif [[ "$gdm3_enabled" == "true" ]]; then
    active_dm="gdm3"
  fi

  python3 - "$installed" "$greetd_enabled" "$gdm3_enabled" "$intro_enabled" "$active_dm" <<'PY'
import json
import sys

def b(s):
    return s.lower() == "true"

print(json.dumps({
    "installed": b(sys.argv[1]),
    "greetd_enabled": b(sys.argv[2]),
    "gdm3_enabled": b(sys.argv[3]),
    "intro_enabled": b(sys.argv[4]),
    "active_dm": sys.argv[5],
}, indent=2))
PY
}

cmd_enable() {
  if [[ ! -d "$OPT_DIR" ]]; then
    echo "Error: ${OPT_DIR} does not exist. Run install-greeter.sh first." >&2
    exit 1
  fi
  if [[ ! -f "$GREETD_CONFIG" ]]; then
    echo "Error: ${GREETD_CONFIG} does not exist. Run install-greeter.sh first." >&2
    exit 1
  fi
  if ! command -v greetd >/dev/null 2>&1; then
    echo "Error: greetd binary is not installed." >&2
    exit 1
  fi
  if ! command -v cage >/dev/null 2>&1; then
    echo "Error: cage binary is not installed." >&2
    exit 1
  fi

  local gdm_unit
  gdm_unit="$(detect_gdm_unit)"

  set_config_intro_enabled "true"

  # 🔒 安全修复: 关键操作不忽略错误，使用明确的日志记录
  if ! systemctl disable "$gdm_unit" >/dev/null 2>&1; then
    echo "Warning: Failed to disable ${gdm_unit}" >&2
  fi
  if [[ "$gdm_unit" != "gdm3.service" ]]; then
    if ! systemctl disable gdm3.service >/dev/null 2>&1; then
      echo "Note: gdm3.service not disabled (may not exist)" >&2
    fi
  fi
  if [[ "$gdm_unit" != "gdm.service" ]]; then
    if ! systemctl disable gdm.service >/dev/null 2>&1; then
      echo "Note: gdm.service not disabled (may not exist)" >&2
    fi
  fi

  # 关键操作: greetd 启用失败则报错并退出
  if ! systemctl enable --force greetd.service; then
    echo "Error: Failed to enable greetd.service" >&2
    exit 1
  fi
  update_default_dm_file "greetd"

  echo "boot-ani enabled (greetd.service enabled, ${gdm_unit} disabled, introEnabled=true)."
}

cmd_disable() {
  local gdm_unit
  gdm_unit="$(detect_gdm_unit)"

  if [[ -f "$ETC_CONFIG" ]]; then
    set_config_intro_enabled "false"
  fi

  # 🔒 安全修复: 非关键操作记录警告而非静默忽略
  if ! systemctl disable greetd.service >/dev/null 2>&1; then
    echo "Warning: Failed to disable greetd.service" >&2
  fi

  # 关键操作: GDM 启用失败则报错并退出
  if ! systemctl enable --force "$gdm_unit"; then
    echo "Error: Failed to enable ${gdm_unit}" >&2
    exit 1
  fi
  update_default_dm_file "gdm3"

  echo "boot-ani disabled (${gdm_unit} enabled, greetd.service disabled, introEnabled=false)."
}

cmd_sync() {
  local project_dir=""
  local apply_dm="false"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --apply-dm)
        apply_dm="true"
        shift
        ;;
      -*)
        echo "Error: Unknown option for sync: $1" >&2
        exit 1
        ;;
      *)
        if [[ -z "$project_dir" ]]; then
          project_dir="$1"
        else
          echo "Error: Unexpected argument: $1" >&2
          exit 1
        fi
        shift
        ;;
    esac
  done

  if [[ -z "$project_dir" ]]; then
    echo "Error: sync requires <project_dir>." >&2
    usage >&2
    exit 1
  fi

  if [[ ! -d "$project_dir" ]]; then
    echo "Error: project_dir does not exist: ${project_dir}" >&2
    exit 1
  fi

  local resolved_dir
  resolved_dir="$(cd "$project_dir" && pwd -P)"
  local src_cfg="${resolved_dir}/config.json"

  if [[ ! -f "$src_cfg" ]]; then
    echo "Error: Missing config.json in ${resolved_dir}" >&2
    exit 1
  fi

  if ! python3 -c 'import json, sys; json.load(open(sys.argv[1], "r", encoding="utf-8"))' "$src_cfg" >/dev/null 2>&1; then
    echo "Error: Invalid JSON in ${src_cfg}" >&2
    exit 1
  fi

  install -d -m 0755 "$ETC_DIR" "$OPT_DIR" "${OPT_DIR}/assets"
  install -m 0644 "$src_cfg" "$ETC_CONFIG"

  local src_assets="${resolved_dir}/assets"
  if [[ -d "$src_assets" ]]; then
    if [[ -f "${src_assets}/avatar-v3.png" ]]; then
      install -m 0644 "${src_assets}/avatar-v3.png" "${OPT_DIR}/assets/avatar-v3.png"
      install -m 0644 "${src_assets}/avatar-v3.png" "${ETC_DIR}/avatar-v3.png"
    fi

    # 🔒 安全修复: Glob 展开限制和白名单验证
    shopt -s nullglob
    local custom_files=("${src_assets}"/custom-avatar.*)
    shopt -u nullglob

    # 限制最多复制 10 个文件，防止 DoS
    if [[ ${#custom_files[@]} -gt 10 ]]; then
      echo "Warning: Found ${#custom_files[@]} custom-avatar files, limiting to first 10" >&2
      custom_files=("${custom_files[@]:0:10}")
    fi

    for f in "${custom_files[@]}"; do
      if [[ -f "$f" ]]; then
        local fname
        fname="$(basename "$f")"
        local ext="${fname##*.}"

        # 验证文件扩展名白名单
        case "$ext" in
          png|jpg|jpeg|webp)
            install -m 0644 "$f" "${OPT_DIR}/assets/${fname}"
            install -m 0644 "$f" "${ETC_DIR}/${fname}"
            ;;
          *)
            echo "Warning: Skipping ${fname} - unsupported extension ${ext}" >&2
            ;;
        esac
      fi
    done
  fi

  chmod 0755 "$ETC_DIR" "$OPT_DIR" "${OPT_DIR}/assets"
  echo "Synced config.json and avatar assets from ${resolved_dir}."

  if [[ "$apply_dm" == "true" ]]; then
    local intro_state
    intro_state="$(read_config_intro_enabled "$ETC_CONFIG")"
    if [[ "$intro_state" == "false" ]]; then
      cmd_disable
    else
      cmd_enable
    fi
  fi
}

SUBCMD="${1:-}"
if [[ -z "$SUBCMD" ]]; then
  usage >&2
  exit 1
fi
shift

case "$SUBCMD" in
  status)
    cmd_status "$@"
    ;;
  enable)
    cmd_enable "$@"
    ;;
  disable)
    cmd_disable "$@"
    ;;
  sync)
    cmd_sync "$@"
    ;;
  *)
    echo "Error: Unknown subcommand: ${SUBCMD}" >&2
    usage >&2
    exit 1
    ;;
esac
