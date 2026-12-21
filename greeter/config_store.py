"""Configuration persistence, normalization, avatar management, and bridge payload builder."""

from __future__ import annotations

import copy
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from . import system_probe

# Configure logger for security warnings
logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
PROJECT_CONFIG_PATH = PROJECT_ROOT / "config.json"
SYSTEM_CONFIG_PATH = Path("/etc/boot-ani/config.json")
SYSTEM_INSTALL_DIR = Path("/opt/boot-ani")
SYSTEM_CTL_PATH = Path("/usr/local/libexec/boot-ani-ctl")

DEFAULT_AVATAR_PATH = ""
VALID_THEMES = {"dark", "light"}
VALID_FILTERS = {"duotone-cyan", "amber-terminal", "mono-blueprint", "clean-hud"}
VALID_PACINGS = {"full", "fast"}
VALID_EXITS = {"shutter", "fade", "mosaic"}
VALID_AVATAR_EXTS = {".png", ".jpg", ".jpeg", ".webp"}

_C_ENV = {**os.environ, "LC_ALL": "C", "LANG": "C"}

DEFAULT_SYSTEM_SECTION: dict[str, Any] = {
    "osName": "Ubuntu",
    "osVersion": "26.04 LTS",
    "osCodename": "Resolute Raccoon",
    "host": "UBUNTU-26.04",
    "kernel": "Linux 7.0.0",
    "kernelFull": "7.0.0",
    "arch": "x86_64",
    "initSystem": "systemd",
    "pkgManager": "apt · dpkg",
    "desktopEnv": "GNOME",
    "displayServer": "Wayland",
    "resolution": "1920 × 1080",
    "drmMode": "drm / kms",
    "filesystem": "ext4",
    "networkShort": "offline",
    "networkSummary": "Offline",
    "securityTag": "AppArmor // LSM",
    "uefiStatus": "UEFI Boot",
    "tpmStatus": "TPM 2.0 · PCR sealed",
    "audioStack": "PipeWire · ALSA",
    "uptimeSeconds": 0,
    "cpu": "",
    "gpu": "",
    "ram": "",
    "battery": {
        "present": False,
        "device": "AC",
        "badge": "AC online",
        "percent": 100,
        "status": "AC",
        "remaining": "AC direct",
        "powerDetail": "Desktop PSU",
        "profile": "balanced",
        "temp": "--.-°C",
    },
}

DEFAULT_CONFIG: dict[str, Any] = {
    "introEnabled": True,
    "allowSkip": False,
    "theme": "dark",
    "avatarPath": DEFAULT_AVATAR_PATH,
    "session": "ubuntu",
    "sessionTimeoutMs": 8000,
    "fast": False,
    "accentColor": "#E95420",
    "operator": {
        "name": "User",
        "id": "OP-01",
        "role": "ROOT // OPERATOR",
        "host": "UBUNTU-26.04",
        "loginName": "",
        "uid": None,
        "home": "",
        "shell": "bash 5.2",
        "group": "sudo",
        "lastLogin": "--.-- --:--",
    },
    "avatar": {
        "src": DEFAULT_AVATAR_PATH,
        "filterPreset": "duotone-cyan",
    },
    "standbyBackground": "",
    "audio": {
        "voiceEnabled": True,
        "sfxEnabled": True,
        "voiceVolume": 0.9,
        "sfxVolume": 0.45,
    },
    "pacing": "full",
    "exitEffect": "mosaic",
    "systemBadges": ["KRN 7.0", "DRM/KMS", "Graphics Card", "PAM", "WAYLAND"],
    "system": copy.deepcopy(DEFAULT_SYSTEM_SECTION),
}


def _clean_str(value: Any, fallback: str = "") -> str:
    if isinstance(value, str):
        stripped = value.strip()
        return stripped if stripped else fallback
    return fallback


def _clamp_number(value: Any, low: float, high: float, fallback: float) -> float:
    if isinstance(value, bool):
        return fallback
    try:
        num = float(value)
    except (TypeError, ValueError):
        return fallback
    if not (num == num) or num in (float("inf"), float("-inf")):
        return fallback
    return max(low, min(high, num))


def _normalize_hex_color(value: Any, fallback: str) -> str:
    if not isinstance(value, str):
        return fallback
    clean = value.strip().lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{3}", clean):
        return "#" + "".join(ch * 2 for ch in clean).upper()
    if re.fullmatch(r"[0-9a-fA-F]{6}", clean):
        return f"#{clean.upper()}"
    return fallback


def _normalize_badges(raw: Any, fallback: list[str]) -> list[str]:
    if not isinstance(raw, list):
        return list(fallback)
    badges: list[str] = []
    for item in raw:
        if isinstance(item, str):
            text = item.strip().upper()
            if text and text not in badges:
                badges.append(text)
        if len(badges) >= 8:
            break
    return badges if badges else list(fallback)


def _normalize_battery(raw: Any) -> dict[str, Any]:
    default_bat = copy.deepcopy(DEFAULT_SYSTEM_SECTION["battery"])
    if not isinstance(raw, dict):
        return default_bat
    percent_raw = raw.get("percent", default_bat["percent"])
    try:
        percent = max(0, min(100, int(percent_raw)))
    except (TypeError, ValueError):
        percent = default_bat["percent"]
    return {
        "present": bool(raw.get("present", default_bat["present"])),
        "device": _clean_str(raw.get("device"), default_bat["device"]),
        "badge": _clean_str(raw.get("badge"), default_bat["badge"]),
        "percent": percent,
        "status": _clean_str(raw.get("status"), default_bat["status"]),
        "remaining": _clean_str(raw.get("remaining"), default_bat["remaining"]),
        "powerDetail": _clean_str(raw.get("powerDetail"), default_bat["powerDetail"]),
        "profile": _clean_str(raw.get("profile"), default_bat["profile"]),
        "temp": _clean_str(raw.get("temp"), default_bat["temp"]),
    }


def _normalize_system_section(raw: Any) -> dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {}
    for key, default_val in DEFAULT_SYSTEM_SECTION.items():
        if key == "battery":
            out["battery"] = _normalize_battery(src.get("battery"))
        elif key == "uptimeSeconds":
            val = src.get("uptimeSeconds", default_val)
            try:
                out["uptimeSeconds"] = max(0, int(val))
            except (TypeError, ValueError):
                out["uptimeSeconds"] = 0
        else:
            val = src.get(key)
            out[key] = val.strip() if isinstance(val, str) else default_val
    return out


def _validate_config_schema(raw: Any) -> tuple[bool, list[str]]:
    """
    Validate the JSON config structure against a strict schema.

    Returns:
        (is_valid, error_messages): A tuple where is_valid is True if config passes
        all validation checks, and error_messages contains human-readable warnings.

    Security: This function prevents injection of malicious data types, excessive
    values, and invalid nested structures in the configuration JSON.
    """
    errors: list[str] = []

    # Rule 1: Root must be a dictionary (not array, string, etc.)
    if not isinstance(raw, dict):
        errors.append(f"Config root must be an object/dict, got {type(raw).__name__}")
        return False, errors

    # Rule 2: Validate top-level boolean fields
    for bool_field in ("introEnabled", "allowSkip", "fast"):
        if bool_field in raw and not isinstance(raw[bool_field], bool):
            errors.append(f"Field '{bool_field}' must be boolean, got {type(raw[bool_field]).__name__}")

    # Rule 3: Validate theme enum
    if "theme" in raw:
        if not isinstance(raw["theme"], str):
            errors.append(f"Field 'theme' must be string, got {type(raw['theme']).__name__}")
        elif raw["theme"] not in VALID_THEMES:
            errors.append(f"Field 'theme' must be one of {sorted(VALID_THEMES)}, got {raw['theme']!r}")

    # Rule 4: Validate pacing enum
    if "pacing" in raw:
        if not isinstance(raw["pacing"], str):
            errors.append(f"Field 'pacing' must be string, got {type(raw['pacing']).__name__}")
        elif raw["pacing"] not in VALID_PACINGS:
            errors.append(f"Field 'pacing' must be one of {sorted(VALID_PACINGS)}, got {raw['pacing']!r}")

    # Rule 5: Validate exitEffect enum
    if "exitEffect" in raw:
        if not isinstance(raw["exitEffect"], str):
            errors.append(f"Field 'exitEffect' must be string, got {type(raw['exitEffect']).__name__}")
        elif raw["exitEffect"] not in VALID_EXITS:
            errors.append(f"Field 'exitEffect' must be one of {sorted(VALID_EXITS)}, got {raw['exitEffect']!r}")

    # Rule 6: Validate sessionTimeoutMs range (1000-300000ms = 1-300 seconds)
    if "sessionTimeoutMs" in raw:
        val = raw["sessionTimeoutMs"]
        if isinstance(val, bool):
            errors.append("Field 'sessionTimeoutMs' must be number, got boolean")
        elif not isinstance(val, (int, float)):
            errors.append(f"Field 'sessionTimeoutMs' must be number, got {type(val).__name__}")
        elif isinstance(val, (int, float)):
            if val != val:  # NaN check
                errors.append("Field 'sessionTimeoutMs' cannot be NaN")
            elif val in (float("inf"), float("-inf")):
                errors.append("Field 'sessionTimeoutMs' cannot be infinite")
            elif not (1000 <= val <= 300000):
                errors.append(f"Field 'sessionTimeoutMs' must be in range [1000, 300000], got {val}")

    # Rule 7: Validate string fields
    for str_field in ("avatarPath", "session", "accentColor", "standbyBackground"):
        if str_field in raw and not isinstance(raw[str_field], str):
            errors.append(f"Field '{str_field}' must be string, got {type(raw[str_field]).__name__}")

    # Rule 8: Validate accentColor format (must be valid hex color)
    if "accentColor" in raw and isinstance(raw["accentColor"], str):
        color = raw["accentColor"].strip().lstrip("#")
        if not re.fullmatch(r"[0-9a-fA-F]{3}([0-9a-fA-F]{3})?", color):
            errors.append(f"Field 'accentColor' must be valid hex color (#RGB or #RRGGBB), got {raw['accentColor']!r}")

    # Rule 9: Validate systemBadges array
    if "systemBadges" in raw:
        badges = raw["systemBadges"]
        if not isinstance(badges, list):
            errors.append(f"Field 'systemBadges' must be array, got {type(badges).__name__}")
        else:
            for i, badge in enumerate(badges):
                if not isinstance(badge, str):
                    errors.append(f"Field 'systemBadges[{i}]' must be string, got {type(badge).__name__}")
            if len(badges) > 8:
                errors.append(f"Field 'systemBadges' exceeds maximum length of 8, got {len(badges)}")

    # Rule 10: Validate nested operator object
    if "operator" in raw:
        op = raw["operator"]
        if not isinstance(op, dict):
            errors.append(f"Field 'operator' must be object, got {type(op).__name__}")
        else:
            # Validate operator string fields
            for op_str_field in ("name", "id", "role", "host", "loginName", "home", "shell", "group", "lastLogin"):
                if op_str_field in op and not isinstance(op[op_str_field], str):
                    errors.append(f"Field 'operator.{op_str_field}' must be string, got {type(op[op_str_field]).__name__}")

            # Validate operator.uid (must be integer or null)
            if "uid" in op:
                uid = op["uid"]
                if uid is not None and (not isinstance(uid, int) or isinstance(uid, bool)):
                    errors.append(f"Field 'operator.uid' must be integer or null, got {type(uid).__name__}")
                elif isinstance(uid, int) and not isinstance(uid, bool):
                    if uid < 0 or uid > 65535:
                        errors.append(f"Field 'operator.uid' must be in range [0, 65535], got {uid}")

    # Rule 11: Validate nested avatar object
    if "avatar" in raw:
        avatar = raw["avatar"]
        if not isinstance(avatar, dict):
            errors.append(f"Field 'avatar' must be object, got {type(avatar).__name__}")
        else:
            if "src" in avatar and not isinstance(avatar["src"], str):
                errors.append(f"Field 'avatar.src' must be string, got {type(avatar['src']).__name__}")

            if "filterPreset" in avatar:
                preset = avatar["filterPreset"]
                if not isinstance(preset, str):
                    errors.append(f"Field 'avatar.filterPreset' must be string, got {type(preset).__name__}")
                elif preset not in VALID_FILTERS:
                    errors.append(f"Field 'avatar.filterPreset' must be one of {sorted(VALID_FILTERS)}, got {preset!r}")

    # Rule 12: Validate nested audio object
    if "audio" in raw:
        audio = raw["audio"]
        if not isinstance(audio, dict):
            errors.append(f"Field 'audio' must be object, got {type(audio).__name__}")
        else:
            # Validate boolean fields
            for audio_bool in ("voiceEnabled", "sfxEnabled"):
                if audio_bool in audio and not isinstance(audio[audio_bool], bool):
                    errors.append(f"Field 'audio.{audio_bool}' must be boolean, got {type(audio[audio_bool]).__name__}")

            # Validate volume fields (0.0 to 1.0)
            for vol_field in ("voiceVolume", "sfxVolume"):
                if vol_field in audio:
                    vol = audio[vol_field]
                    if isinstance(vol, bool):
                        errors.append(f"Field 'audio.{vol_field}' must be number, got boolean")
                    elif not isinstance(vol, (int, float)):
                        errors.append(f"Field 'audio.{vol_field}' must be number, got {type(vol).__name__}")
                    elif isinstance(vol, (int, float)):
                        if vol != vol:  # NaN check
                            errors.append(f"Field 'audio.{vol_field}' cannot be NaN")
                        elif vol in (float("inf"), float("-inf")):
                            errors.append(f"Field 'audio.{vol_field}' cannot be infinite")
                        elif not (0.0 <= vol <= 1.0):
                            errors.append(f"Field 'audio.{vol_field}' must be in range [0.0, 1.0], got {vol}")

    # Rule 13: Validate nested system object
    if "system" in raw:
        system = raw["system"]
        if not isinstance(system, dict):
            errors.append(f"Field 'system' must be object, got {type(system).__name__}")
        else:
            # Validate system string fields
            system_str_fields = [
                "osName", "osVersion", "osCodename", "host", "kernel", "kernelFull",
                "arch", "initSystem", "pkgManager", "desktopEnv", "displayServer",
                "resolution", "drmMode", "filesystem", "networkShort", "networkSummary",
                "securityTag", "uefiStatus", "tpmStatus", "audioStack", "cpu", "gpu", "ram"
            ]
            for sys_str_field in system_str_fields:
                if sys_str_field in system and not isinstance(system[sys_str_field], str):
                    errors.append(f"Field 'system.{sys_str_field}' must be string, got {type(system[sys_str_field]).__name__}")

            # Validate system.uptimeSeconds
            if "uptimeSeconds" in system:
                uptime = system["uptimeSeconds"]
                if isinstance(uptime, bool):
                    errors.append("Field 'system.uptimeSeconds' must be integer, got boolean")
                elif not isinstance(uptime, int):
                    errors.append(f"Field 'system.uptimeSeconds' must be integer, got {type(uptime).__name__}")
                elif isinstance(uptime, int) and uptime < 0:
                    errors.append(f"Field 'system.uptimeSeconds' must be non-negative, got {uptime}")

            # Rule 14: Validate nested system.battery object
            if "battery" in system:
                battery = system["battery"]
                if not isinstance(battery, dict):
                    errors.append(f"Field 'system.battery' must be object, got {type(battery).__name__}")
                else:
                    # Validate battery.present boolean
                    if "present" in battery and not isinstance(battery["present"], bool):
                        errors.append(f"Field 'system.battery.present' must be boolean, got {type(battery['present']).__name__}")

                    # Validate battery string fields
                    for bat_str_field in ("device", "badge", "status", "remaining", "powerDetail", "profile", "temp"):
                        if bat_str_field in battery and not isinstance(battery[bat_str_field], str):
                            errors.append(f"Field 'system.battery.{bat_str_field}' must be string, got {type(battery[bat_str_field]).__name__}")

                    # Validate battery.percent (0-100)
                    if "percent" in battery:
                        percent = battery["percent"]
                        if isinstance(percent, bool):
                            errors.append("Field 'system.battery.percent' must be integer, got boolean")
                        elif not isinstance(percent, int):
                            errors.append(f"Field 'system.battery.percent' must be integer, got {type(percent).__name__}")
                        elif isinstance(percent, int) and not (0 <= percent <= 100):
                            errors.append(f"Field 'system.battery.percent' must be in range [0, 100], got {percent}")

    # Determine overall validity: config is valid if no errors found
    is_valid = len(errors) == 0
    return is_valid, errors


def normalize_config(raw: Any = None) -> dict[str, Any]:
    """Merge and validate raw config dict against full defaults."""
    safe = raw if isinstance(raw, dict) else {}
    raw_op = safe.get("operator") if isinstance(safe.get("operator"), dict) else {}
    raw_avatar = safe.get("avatar") if isinstance(safe.get("avatar"), dict) else {}
    raw_audio = safe.get("audio") if isinstance(safe.get("audio"), dict) else {}

    intro_enabled = (
        safe["introEnabled"]
        if isinstance(safe.get("introEnabled"), bool)
        else DEFAULT_CONFIG["introEnabled"]
    )
    allow_skip = (
        safe["allowSkip"]
        if isinstance(safe.get("allowSkip"), bool)
        else DEFAULT_CONFIG["allowSkip"]
    )
    theme = safe["theme"] if safe.get("theme") in VALID_THEMES else DEFAULT_CONFIG["theme"]
    session = _clean_str(safe.get("session"), DEFAULT_CONFIG["session"])
    session_timeout_ms = round(
        _clamp_number(
            safe.get("sessionTimeoutMs", DEFAULT_CONFIG["sessionTimeoutMs"]),
            1000,
            60000,
            DEFAULT_CONFIG["sessionTimeoutMs"],
        )
    )

    exit_effect = (
        safe["exitEffect"]
        if safe.get("exitEffect") in VALID_EXITS
        else DEFAULT_CONFIG["exitEffect"]
    )

    raw_avatar_path = safe.get("avatarPath").strip() if isinstance(safe.get("avatarPath"), str) else ""
    raw_avatar_src = raw_avatar.get("src").strip() if isinstance(raw_avatar.get("src"), str) else ""
    resolved_avatar = raw_avatar_path or raw_avatar_src or ""

    has_fast = isinstance(safe.get("fast"), bool)
    has_pacing = safe.get("pacing") in VALID_PACINGS
    if has_fast and has_pacing:
        fast = bool(safe["fast"]) or (safe["pacing"] == "fast")
        pacing = "fast" if fast else "full"
    elif has_fast:
        fast = bool(safe["fast"])
        pacing = "fast" if fast else "full"
    elif has_pacing:
        pacing = str(safe["pacing"])
        fast = pacing == "fast"
    else:
        fast = DEFAULT_CONFIG["fast"]
        pacing = DEFAULT_CONFIG["pacing"]

    raw_uid = raw_op.get("uid")
    uid: int | None
    if isinstance(raw_uid, int) and not isinstance(raw_uid, bool):
        uid = raw_uid
    else:
        uid = None

    filter_preset = (
        raw_avatar["filterPreset"]
        if raw_avatar.get("filterPreset") in VALID_FILTERS
        else DEFAULT_CONFIG["avatar"]["filterPreset"]
    )

    return {
        "introEnabled": intro_enabled,
        "allowSkip": allow_skip,
        "theme": theme,
        "avatarPath": resolved_avatar,
        "session": session,
        "sessionTimeoutMs": session_timeout_ms,
        "fast": fast,
        "accentColor": _normalize_hex_color(safe.get("accentColor"), DEFAULT_CONFIG["accentColor"]),
        "operator": {
            "name": _clean_str(raw_op.get("name"), DEFAULT_CONFIG["operator"]["name"]),
            "id": _clean_str(raw_op.get("id"), DEFAULT_CONFIG["operator"]["id"]),
            "role": _clean_str(raw_op.get("role"), DEFAULT_CONFIG["operator"]["role"]),
            "host": _clean_str(raw_op.get("host"), DEFAULT_CONFIG["operator"]["host"]),
            "loginName": _clean_str(raw_op.get("loginName"), ""),
            "uid": uid,
            "home": _clean_str(raw_op.get("home"), ""),
            "shell": _clean_str(raw_op.get("shell"), DEFAULT_CONFIG["operator"]["shell"]),
            "group": _clean_str(raw_op.get("group"), DEFAULT_CONFIG["operator"]["group"]),
            "lastLogin": _clean_str(raw_op.get("lastLogin"), DEFAULT_CONFIG["operator"]["lastLogin"]),
        },
        "avatar": {
            "src": resolved_avatar,
            "filterPreset": filter_preset,
        },
        "standbyBackground": (
            safe["standbyBackground"].strip()
            if isinstance(safe.get("standbyBackground"), str)
            else ""
        ),
        "audio": {
            "voiceEnabled": (
                raw_audio["voiceEnabled"]
                if isinstance(raw_audio.get("voiceEnabled"), bool)
                else DEFAULT_CONFIG["audio"]["voiceEnabled"]
            ),
            "sfxEnabled": (
                raw_audio["sfxEnabled"]
                if isinstance(raw_audio.get("sfxEnabled"), bool)
                else DEFAULT_CONFIG["audio"]["sfxEnabled"]
            ),
            "voiceVolume": _clamp_number(
                raw_audio.get("voiceVolume", DEFAULT_CONFIG["audio"]["voiceVolume"]),
                0.0,
                1.0,
                DEFAULT_CONFIG["audio"]["voiceVolume"],
            ),
            "sfxVolume": _clamp_number(
                raw_audio.get("sfxVolume", DEFAULT_CONFIG["audio"]["sfxVolume"]),
                0.0,
                1.0,
                DEFAULT_CONFIG["audio"]["sfxVolume"],
            ),
        },
        "pacing": pacing,
        "exitEffect": exit_effect,
        "systemBadges": _normalize_badges(safe.get("systemBadges"), DEFAULT_CONFIG["systemBadges"]),
        "system": _normalize_system_section(safe.get("system")),
    }


def load_config(path: Path | None = None) -> dict[str, Any]:
    """
    Load config JSON from `path` (default PROJECT_CONFIG_PATH) and merge with defaults.

    Security: This function performs comprehensive JSON schema validation to prevent
    malicious or malformed configuration data from causing security issues.

    Validation includes:
    - Type checking for all fields (string, int, bool, object, array)
    - Range validation for numeric fields (sessionTimeoutMs: 1000-300000)
    - Enum validation for constrained string fields (theme, pacing, exitEffect, filterPreset)
    - Nested object validation (operator, avatar, audio, system, battery)
    - Array bounds checking (systemBadges max 8 items)
    - Special value rejection (NaN, Infinity for numeric fields)

    Invalid configurations are logged as warnings but return safe defaults,
    ensuring the application never crashes due to bad config data.
    """
    target = Path(path) if path is not None else PROJECT_CONFIG_PATH
    raw: dict[str, Any] = {}

    if target.is_file():
        try:
            # Step 1: Parse JSON (may raise JSONDecodeError for malformed JSON)
            loaded = json.loads(target.read_text(encoding="utf-8"))

            # Step 2: Validate JSON structure against schema
            if isinstance(loaded, dict):
                is_valid, validation_errors = _validate_config_schema(loaded)

                if not is_valid:
                    # Log all validation errors but continue with safe defaults
                    logger.warning(
                        f"Configuration validation failed for {target}. "
                        f"Found {len(validation_errors)} error(s). Using safe defaults."
                    )
                    for error_msg in validation_errors:
                        logger.warning(f"  - {error_msg}")
                    # Return normalized defaults instead of potentially dangerous data
                    raw = {}
                else:
                    # Config passed validation, use it
                    raw = loaded
            else:
                # JSON root is not a dictionary (could be array, string, etc.)
                logger.warning(
                    f"Configuration root must be an object, got {type(loaded).__name__}. "
                    f"Using safe defaults."
                )
                raw = {}

        except json.JSONDecodeError as e:
            # JSON syntax error (malformed JSON)
            logger.warning(
                f"Failed to parse JSON from {target}: {e}. Using safe defaults."
            )
            raw = {}
        except OSError as e:
            # File read error (permissions, disk error, etc.)
            logger.warning(
                f"Failed to read config file {target}: {e}. Using safe defaults."
            )
            raw = {}

    # Step 3: Normalize and merge with defaults (defensive normalization)
    return normalize_config(raw)



def save_config(cfg: dict[str, Any], path: Path | None = None) -> Path:
    """Atomically write normalized config as 2-space UTF-8 JSON."""
    target = Path(path) if path is not None else PROJECT_CONFIG_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    normalized = normalize_config(cfg)

    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(target.parent),
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = handle.name
            json.dump(normalized, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path is not None and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    return target


def import_avatar(src_image_path: str | Path, project_root: Path | None = None) -> str:
    """Validate and copy an avatar image to `assets/custom-avatar.<ext>`."""
    # 🔒 安全修复: 解析符号链接并验证路径在允许范围内
    src = Path(src_image_path).resolve()

    # 验证路径不遍历到危险目录
    allowed_roots = [
        Path.home(),
        Path("/usr/share/pixmaps"),
        Path("/usr/share/icons"),
        PROJECT_ROOT,
    ]
    if not any(src.is_relative_to(root) for root in allowed_roots):
        # 🔒 安全修复: 详细日志供管理员，但错误消息不暴露具体路径
        logger.error("Avatar path outside allowed directories: %s (allowed: home, /usr/share/pixmaps, /usr/share/icons, project root)", src)
        raise ValueError(
            "Avatar path outside allowed directories. See system logs for details."
        )

    if not src.is_file():
        # 🔒 安全修复: 详细日志供管理员，但错误消息不暴露具体路径
        logger.error("Avatar source file not found: %s", src)
        raise FileNotFoundError("Avatar source file not found. See system logs for details.")

    ext = src.suffix.lower()
    if ext not in VALID_AVATAR_EXTS:
        raise ValueError(
            f"Unsupported avatar image extension {ext!r}; allowed: {sorted(VALID_AVATAR_EXTS)}"
        )

    root = Path(project_root) if project_root is not None else PROJECT_ROOT
    assets_dir = root / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    dest = assets_dir / f"custom-avatar{ext}"
    if src.resolve() != dest.resolve():
        shutil.copy2(src, dest)
    try:
        os.chmod(dest, 0o644)
    except OSError:
        pass

    for old_ext in VALID_AVATAR_EXTS:
        if old_ext == ext:
            continue
        old_file = assets_dir / f"custom-avatar{old_ext}"
        if old_file.exists():
            try:
                old_file.unlink()
            except OSError:
                pass

    return f"./assets/custom-avatar{ext}"


def clear_avatar(
    config: dict[str, Any] | None = None,
    project_dir: str | Path | None = None,
) -> str:
    """Clear avatar paths on `config` and remove any `assets/custom-avatar.*` files."""
    if isinstance(config, dict):
        config["avatarPath"] = ""
        avatar_cfg = config.get("avatar")
        if not isinstance(avatar_cfg, dict):
            avatar_cfg = {"filterPreset": DEFAULT_CONFIG["avatar"]["filterPreset"]}
            config["avatar"] = avatar_cfg
        avatar_cfg["src"] = ""

    root = Path(project_dir) if project_dir is not None else PROJECT_ROOT
    assets_dir = root / "assets"
    if assets_dir.is_dir():
        for custom_file in assets_dir.glob("custom-avatar.*"):
            if custom_file.is_file():
                try:
                    custom_file.unlink()
                except OSError:
                    pass

    return ""


reset_avatar = clear_avatar


def apply_system_probe_to_config(cfg: dict[str, Any], probe_result: dict[str, Any]) -> dict[str, Any]:
    """Update config `system`, `operator.host`, and `systemBadges` while preserving user settings."""
    next_cfg = normalize_config(cfg)
    probe = probe_result if isinstance(probe_result, dict) else {}

    merged_sys = copy.deepcopy(next_cfg["system"])
    for key in DEFAULT_SYSTEM_SECTION:
        if key not in probe:
            continue
        if key == "battery":
            merged_sys["battery"] = _normalize_battery(probe.get("battery"))
        elif key == "uptimeSeconds":
            try:
                merged_sys["uptimeSeconds"] = max(0, int(probe["uptimeSeconds"]))
            except (TypeError, ValueError):
                pass
        elif isinstance(probe[key], str):
            merged_sys[key] = probe[key].strip()

    next_cfg["system"] = _normalize_system_section(merged_sys)

    probed_host = _clean_str(probe.get("host"), "")
    if probed_host:
        next_cfg["operator"]["host"] = probed_host

    probed_badges = probe.get("systemBadges")
    if isinstance(probed_badges, list) and probed_badges:
        next_cfg["systemBadges"] = _normalize_badges(probed_badges, next_cfg["systemBadges"])

    return next_cfg


def apply_user_to_config(cfg: dict[str, Any], user_info: dict[str, Any]) -> dict[str, Any]:
    """Write selected user metadata into `cfg['operator']`."""
    next_cfg = normalize_config(cfg)
    user = user_info if isinstance(user_info, dict) else {}

    login_name = _clean_str(user.get("loginName"), next_cfg["operator"]["loginName"])
    display_name = _clean_str(
        user.get("displayName"),
        login_name.upper() if login_name else next_cfg["operator"]["name"],
    )

    raw_uid = user.get("uid")
    uid = raw_uid if isinstance(raw_uid, int) and not isinstance(raw_uid, bool) else next_cfg["operator"]["uid"]

    groups = user.get("groups")
    if isinstance(groups, list) and groups:
        primary_group = _clean_str(groups[0], next_cfg["operator"]["group"])
    else:
        primary_group = _clean_str(user.get("group"), next_cfg["operator"]["group"])

    next_cfg["operator"]["name"] = display_name
    next_cfg["operator"]["loginName"] = login_name
    next_cfg["operator"]["uid"] = uid
    next_cfg["operator"]["home"] = _clean_str(user.get("home"), next_cfg["operator"]["home"])
    next_cfg["operator"]["shell"] = _clean_str(user.get("shell"), next_cfg["operator"]["shell"])
    next_cfg["operator"]["group"] = primary_group
    next_cfg["operator"]["lastLogin"] = _clean_str(
        user.get("lastLogin"),
        next_cfg["operator"]["lastLogin"] or "--.-- --:--",
    )
    return next_cfg


def build_display_data_payload(cfg: dict[str, Any], live_probe: bool = True) -> dict[str, Any]:
    """Build the `display-data` payload consumed by `src/js/bridge.js` and `v3-dom.js`."""
    norm = normalize_config(cfg)
    op = norm["operator"]
    sys_cfg = copy.deepcopy(norm["system"])

    last_login = op["lastLogin"] or "--.-- --:--"
    if live_probe:
        live_sys = system_probe.probe_system()
        # Refresh volatile runtime metrics; fill empty static system fields from live probe
        for volatile_key in ("uptimeSeconds", "battery", "networkShort", "networkSummary"):
            if volatile_key in live_sys:
                sys_cfg[volatile_key] = live_sys[volatile_key]
        for key, val in live_sys.items():
            if key in ("uptimeSeconds", "battery", "networkShort", "networkSummary", "systemBadges"):
                continue
            if not sys_cfg.get(key):
                sys_cfg[key] = val

        login_name = op.get("loginName") or ""
        users = system_probe.probe_users()
        matched_user = None
        if login_name:
            for u in users:
                if u.get("loginName") == login_name:
                    matched_user = u
                    break
        if matched_user is None:
            matched_user = system_probe.probe_current_or_primary_user(users)
        if matched_user:
            last_login = _clean_str(matched_user.get("lastLogin"), last_login)

    badges = list(norm["systemBadges"])
    avatar = norm["avatarPath"] or norm["avatar"]["src"] or ""
    host = op["host"] or sys_cfg.get("host") or "LOCALHOST"
    display_server = _clean_str(sys_cfg.get("displayServer"), "Wayland")
    desktop_env = _clean_str(sys_cfg.get("desktopEnv"), display_server.upper())

    return {
        "userName": op["name"],
        "loginName": op["loginName"] or op["name"].lower(),
        "operatorId": op["id"],
        "operatorRole": op["role"],
        "avatar": avatar,
        "osName": _clean_str(sys_cfg.get("osName"), "Ubuntu"),
        "osVersion": _clean_str(sys_cfg.get("osVersion"), "26.04 LTS"),
        "osCodename": _clean_str(sys_cfg.get("osCodename"), "Resolute Raccoon"),
        "desktopEnv": desktop_env,
        "displayServer": display_server,
        "sessionName": norm["session"],
        "host": host,
        "kernel": _clean_str(sys_cfg.get("kernel"), ""),
        "kernelFull": _clean_str(sys_cfg.get("kernelFull"), ""),
        "arch": _clean_str(sys_cfg.get("arch"), ""),
        "initSystem": _clean_str(sys_cfg.get("initSystem"), ""),
        "pkgManager": _clean_str(sys_cfg.get("pkgManager"), ""),
        "resolution": _clean_str(sys_cfg.get("resolution"), ""),
        "drmMode": _clean_str(sys_cfg.get("drmMode"), ""),
        "filesystem": _clean_str(sys_cfg.get("filesystem"), ""),
        "networkShort": _clean_str(sys_cfg.get("networkShort"), ""),
        "networkSummary": _clean_str(sys_cfg.get("networkSummary"), ""),
        "securityTag": _clean_str(sys_cfg.get("securityTag"), ""),
        "uefiStatus": _clean_str(sys_cfg.get("uefiStatus"), ""),
        "tpmStatus": _clean_str(sys_cfg.get("tpmStatus"), ""),
        "audioStack": _clean_str(sys_cfg.get("audioStack"), ""),
        "uptimeSeconds": sys_cfg.get("uptimeSeconds", 0),
        "battery": _normalize_battery(sys_cfg.get("battery")),
        "shell": op["shell"],
        "group": op["group"],
        "home": op["home"],
        "uid": op["uid"],
        "lastLogin": last_login,
        "hardware": {
            "cpu": _clean_str(sys_cfg.get("cpu"), ""),
            "ram": _clean_str(sys_cfg.get("ram"), ""),
            "gpu": _clean_str(sys_cfg.get("gpu"), ""),
            "badges": badges,
        },
        "operator": {
            **op,
            "lastLogin": last_login,
        },
        "system": sys_cfg,
    }


def _systemctl_is_enabled(unit: str) -> str:
    try:
        proc = subprocess.run(
            ["systemctl", "is-enabled", unit],
            capture_output=True,
            text=True,
            timeout=2.0,
            env=_C_ENV,
            check=False,
        )
        out = proc.stdout.strip()
        if out:
            return out.splitlines()[0].strip()
        err = proc.stderr.strip()
        return err.splitlines()[0].strip() if err else "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def _systemctl_show(unit: str, props: tuple[str, ...]) -> dict[str, str]:
    try:
        args = ["systemctl", "show"]
        for prop in props:
            args.extend(["-p", prop])
        args.append(unit)
        proc = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=2.0,
            env=_C_ENV,
            check=False,
        )
        result: dict[str, str] = {}
        for line in proc.stdout.splitlines():
            if "=" in line:
                key, val = line.split("=", 1)
                result[key.strip()] = val.strip()
        return result
    except (OSError, subprocess.SubprocessError):
        return {}


def _detect_gdm_unit() -> str:
    for candidate in ("gdm.service", "gdm3.service"):
        info = _systemctl_show(candidate, ("LoadState", "Id"))
        if info.get("LoadState") == "loaded" and info.get("Id"):
            return info["Id"]
    for unit_path in (
        Path("/usr/lib/systemd/system/gdm.service"),
        Path("/lib/systemd/system/gdm.service"),
        Path("/usr/lib/systemd/system/gdm3.service"),
        Path("/lib/systemd/system/gdm3.service"),
    ):
        if unit_path.exists():
            try:
                return unit_path.resolve().name
            except OSError:
                return unit_path.name
    return "gdm.service"


def _display_manager_target_stem() -> str:
    dm_symlink = Path("/etc/systemd/system/display-manager.service")
    if dm_symlink.is_symlink() or dm_symlink.exists():
        try:
            return dm_symlink.resolve().stem
        except OSError:
            pass
    return ""


def _is_dm_enabled(unit: str, target_stems: set[str], dm_target_stem: str) -> bool:
    state = _systemctl_is_enabled(unit)
    if state in {"enabled", "enabled-runtime"}:
        return True
    if state in {"masked", "masked-runtime", "not-found"}:
        return False
    # On Ubuntu 26.04, display-manager.service can point to gdm3.service (alias -> gdm.service),
    # causing `systemctl is-enabled gdm.service` to report `disabled` even though GDM is enabled
    # as display-manager.service.
    if dm_target_stem and dm_target_stem in target_stems:
        return True
    return False


def get_system_deployment_status() -> dict[str, Any]:
    """Read-only inspection of system installation, greetd/GDM enablement, and active DM."""
    install_dir_exists = SYSTEM_INSTALL_DIR.is_dir()
    ctl_exists = SYSTEM_CTL_PATH.exists()
    is_installed = install_dir_exists and ctl_exists

    dm_target_stem = _display_manager_target_stem()
    gdm_unit = _detect_gdm_unit()
    greetd_enabled = _is_dm_enabled("greetd.service", {"greetd"}, dm_target_stem)
    gdm_enabled = _is_dm_enabled(gdm_unit, {"gdm", "gdm3"}, dm_target_stem)

    active_dm = dm_target_stem or "none"
    if active_dm == "none":
        default_dm_file = Path("/etc/X11/default-display-manager")
        if default_dm_file.is_file():
            try:
                content = default_dm_file.read_text(encoding="utf-8", errors="replace").strip()
                if content:
                    active_dm = Path(content).name
            except OSError:
                pass

    return {
        "isInstalled": is_installed,
        "installDirExists": install_dir_exists,
        "ctlExists": ctl_exists,
        "greetdEnabled": greetd_enabled,
        "gdmEnabled": gdm_enabled,
        "gdmUnit": gdm_unit,
        "activeDm": active_dm,
        "systemConfigExists": SYSTEM_CONFIG_PATH.is_file(),
    }
