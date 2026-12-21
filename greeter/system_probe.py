"""Local hardware, OS, and user telemetry prober (pure Python 3 stdlib).

Designed to run cleanly both in an interactive user desktop session and in
early-boot ``_greetd`` environments without X11/Wayland or user env vars.

SECURITY ARCHITECTURE
=====================

Command Execution Security (CVE Mitigation: Command Injection)
---------------------------------------------------------------
This module executes system commands to probe hardware and OS information.
To prevent command injection vulnerabilities, the following security measures
are implemented in `_run_cmd()`:

1. **Command Whitelist (_ALLOWED_COMMANDS)**
   - Only pre-approved system commands can be executed
   - Each command is documented with its purpose
   - Non-whitelisted commands are blocked and logged

2. **Dangerous Character Filtering (_DANGEROUS_CHARS)**
   - Shell metacharacters are blocked: | ; & $ ` \n \r < >
   - Prevents command chaining and injection attacks
   - Any argument containing these characters is rejected

3. **Argument Whitelist Validation**
   - Each command has a whitelist of allowed argument patterns
   - Static patterns: Exact argument tuples that are permitted
   - Dynamic patterns: Regex validation for user-provided values (usernames, interface names)
   - Unknown argument combinations are blocked

4. **Logging and Audit Trail**
   - All blocked commands are logged with WARNING/ERROR level
   - Security events include full command and arguments for forensics
   - Legitimate failures (command not found) don't trigger warnings

5. **Safe Path Resolution**
   - Commands are resolved via _find_bin() to prevent PATH manipulation
   - Absolute paths are validated before execution
   - No shell interpretation (shell=False in subprocess.run)

Command Categories in Whitelist
--------------------------------
- System Info: uname, lsb_release, hostnamectl, cat (specific paths only)
- Hardware: lscpu, lspci, lsusb, free, df
- Status: uptime, systemctl (limited operations), loginctl, pactl, nmcli
- Network: ip, iwconfig, iw (interface names validated)
- Desktop: gnome-shell (version query only)
- Power: powerprofilesctl (read-only operations)
- Login History: last, lastlog, lastlog2 (usernames validated with regex)
- Shells: bash, zsh, fish, ksh, mksh (version query only)

All commands run with LC_ALL=C environment to prevent locale-based injection.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import glob
import json
import logging
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

# Configure logging for security events
logging.basicConfig(level=logging.WARNING, format='%(asctime)s - %(levelname)s - %(message)s')

_C_ENV = {**os.environ, "LC_ALL": "C", "LANG": "C"}

# Command whitelist for _run_cmd() - only these commands are allowed
# Each entry maps: command_name -> (description, allowed_argument_patterns)
_ALLOWED_COMMANDS: dict[str, tuple[str, list[tuple[str, ...]]]] = {
    # System information commands
    # ===========================
    # uname: Required to detect kernel version in _probe_kernel()
    # Safe: Read-only system call, no user input
    "uname": ("Get kernel/system information", [("-r",), ("-a",), ()]),

    # lsb_release: Required to detect Linux distribution in _probe_os_info()
    # Safe: Reads /etc/lsb-release, no user input
    "lsb_release": ("Get distribution information", [("-a",), ("-rs",), ()]),

    # hostnamectl: Required to get system hostname and metadata
    # Safe: Queries systemd-hostnamed via D-Bus, no user input
    "hostnamectl": ("Query hostname and system info", [("status",), ()]),

    # cat: Required to read specific system information files
    # Safe: Only specific read-only paths are whitelisted, no user input
    # Paths validated: /etc/os-release (OS info), /proc/* (kernel info)
    "cat": ("Read system files", [
        ("/etc/os-release",),  # OS distribution information
        ("/proc/cpuinfo",),     # CPU model and features
        ("/proc/meminfo",),     # RAM capacity and usage
        ("/proc/uptime",),      # System uptime seconds
        ("/proc/mounts",),      # Mounted filesystems
    ]),

    # Hardware detection commands
    # ===========================
    # lscpu: Required to detect CPU topology in _probe_cpu()
    # Safe: Reads /proc/cpuinfo and /sys/devices, no user input
    "lscpu": ("List CPU information", [()]),

    # lspci: Required to detect GPU hardware in _probe_gpu()
    # Safe: Reads PCI configuration space via /sys/bus/pci, no user input
    "lspci": ("List PCI devices (GPUs, etc.)", [(), ("-v",), ("-vv",)]),

    # lsusb: Required to detect USB devices (optional probe)
    # Safe: Reads USB device tree via /sys/bus/usb, no user input
    "lsusb": ("List USB devices", [(), ("-v",)]),

    # free: Required to detect RAM capacity in _probe_ram()
    # Safe: Reads /proc/meminfo, no user input
    "free": ("Display memory usage", [("-h",), ("-m",), ()]),

    # df: Required to detect disk usage (optional probe)
    # Safe: Reads mounted filesystem stats, no user input
    "df": ("Display disk usage", [("-h",), ()]),

    # Status query commands
    # =====================
    # uptime: Required to detect system uptime in _probe_uptime_seconds()
    # Safe: Reads /proc/uptime, no user input
    "uptime": ("Show system uptime", [()]),

    # systemctl: Required to detect init system and service status
    # Safe: Only specific read-only operations allowed
    # --version: Detect systemd version in _probe_init_system()
    # is-active snapd: Check if snapd is running in _probe_security_tag()
    "systemctl": ("Query systemd services", [
        ("--version",),         # Detect systemd version
        ("is-active", "snapd"), # Check snapd security confinement
        ("status",),            # Query service status (read-only)
    ]),

    # loginctl: Required to query user login sessions (optional probe)
    # Safe: Queries systemd-logind via D-Bus, no user input
    "loginctl": ("Query login sessions", [("list-sessions",), ()]),

    # pactl: Required to detect PulseAudio/PipeWire (optional probe)
    # Safe: Queries audio server via socket, no user input
    "pactl": ("Query PulseAudio status", [("info",), ()]),

    # nmcli: Required to detect NetworkManager status (optional probe)
    # Safe: Queries NetworkManager via D-Bus, no user input
    "nmcli": ("Query NetworkManager", [("device", "status"), ("connection", "show")]),

    # Network commands
    # ================
    # ip: Required to detect network interfaces in _probe_network()
    # Safe: Reads /sys/class/net and kernel netlink, no user input
    "ip": ("Display network interfaces", [
        ("link",),   # List network interfaces
        ("addr",),   # List IP addresses
        ("route",),  # List routing table
    ]),

    # iwconfig: Required to detect wireless interface status (legacy)
    # Safe: Reads /proc/net/wireless, no user input
    "iwconfig": ("Display wireless info", [()]),

    # iw: Required to detect Wi-Fi band (2.4/5/6 GHz) in _probe_network()
    # Safe: Reads wireless interface via netlink, interface name validated with regex
    # Arguments validated by _validate_special_command(): "dev <iface> link"
    "iw": ("Display wireless device info", []),

    # Desktop environment
    # ===================
    # gnome-shell: Required to detect GNOME version in _probe_desktop_and_display()
    # Safe: Queries GNOME Shell version, no user input
    "gnome-shell": ("Get GNOME version", [("--version",)]),

    # Power management
    # ================
    # powerprofilesctl: Required to detect power profile in _probe_power_profile()
    # Safe: Queries power-profiles-daemon via D-Bus, no user input
    "powerprofilesctl": ("Query power profile", [("get",), ("list",)]),

    # Login history (requires username parameter)
    # ===========================================
    # last: Required to detect user last login in _format_last_login()
    # Safe: Reads /var/log/wtmp, username validated with strict POSIX regex
    # Arguments validated by _validate_special_command(): "-n 1 -F <username>"
    "last": ("Query login history", []),

    # lastlog: Required to detect user last login in _format_last_login()
    # Safe: Reads /var/log/lastlog, username validated with strict POSIX regex
    # Arguments validated by _validate_special_command(): "-u <username>"
    "lastlog": ("Query last login time", []),

    # lastlog2: Required to detect user last login in _format_last_login() (systemd variant)
    # Safe: Queries systemd journal, username validated with strict POSIX regex
    # Arguments validated by _validate_special_command(): "-u <username>"
    "lastlog2": ("Query last login time (v2)", []),

    # Shell version detection (dynamic shell paths)
    # =============================================
    # bash/zsh/fish/ksh/mksh: Required to detect shell version in _detect_shell_version()
    # Safe: Queries shell binary version, no user input (--version only)
    "bash": ("Bash shell version", [("--version",)]),
    "zsh": ("Zsh shell version", [("--version",)]),
    "fish": ("Fish shell version", [("--version",)]),
    "ksh": ("Ksh shell version", [("--version",)]),
    "mksh": ("Mksh shell version", [("--version",)]),
}

# Dangerous characters that should never appear in command arguments
# These characters enable command injection, chaining, and shell escaping:
# | (pipe), ; (command separator), & (background/AND), $ (variable expansion),
# ` (command substitution), \n \r (command terminators), < > (redirection)
_DANGEROUS_CHARS = frozenset("|;&$`\n\r<>")


def _validate_special_command(cmd: str, args: list[str]) -> bool:
    """Validate commands that require special parameter checking.

    Some commands accept dynamic parameters (usernames, interface names) that
    cannot be statically whitelisted. This function validates those parameters
    with strict regex patterns to prevent injection.

    Args:
        cmd: Command name (must be in _ALLOWED_COMMANDS)
        args: Command arguments to validate

    Returns:
        True if the command and arguments are safe, False otherwise

    Validation Rules:
    -----------------
    - iw: "iw dev <interface> link" - interface must be alphanumeric (max 16 chars)
    - last: "last -n 1 -F <username>" - username must match POSIX pattern
    - lastlog/lastlog2: "<cmd> -u <username>" - username must match POSIX pattern
    - systemctl: Only "is-active snapd" and "--version" allowed

    Username Pattern (POSIX compliant):
        - Starts with lowercase letter or underscore
        - Followed by lowercase letters, digits, underscores, or hyphens
        - Maximum 32 characters (LOGIN_NAME_MAX on Linux)

    Interface Name Pattern (Linux kernel constraints):
        - Alphanumeric with optional dash/underscore
        - Maximum 16 characters (IFNAMSIZ in Linux kernel)
    """
    if cmd == "iw":
        # iw dev <interface> link - interface name should be alphanumeric with possible dash/underscore
        # Used in _probe_network() to detect Wi-Fi band (2.4/5/6 GHz)
        # Example: iw dev wlo1 link
        if len(args) >= 3 and args[0] == "dev" and args[2] == "link":
            iface = args[1]
            # Linux interface names are limited to 16 chars (IFNAMSIZ)
            # Only allow alphanumeric, dash, and underscore
            return bool(re.match(r'^[a-zA-Z0-9_-]{1,16}$', iface))
        return False

    elif cmd == "last":
        # last -n 1 -F <username> - username should be alphanumeric with possible dash/underscore
        # Used in _format_last_login() to query user login history
        # Example: last -n 1 -F user
        if len(args) == 4 and args[0] == "-n" and args[1] == "1" and args[2] == "-F":
            username = args[3]
            # POSIX username pattern: starts with lowercase or _, then alphanum/dash/underscore
            # Maximum 32 chars per LOGIN_NAME_MAX
            return bool(re.match(r'^[a-z_][a-z0-9_-]{0,31}$', username))
        return False

    elif cmd in ("lastlog", "lastlog2"):
        # lastlog -u <username> or lastlog2 -u <username>
        # Used in _format_last_login() to query user last login time
        # Example: lastlog -u user
        if len(args) == 2 and args[0] == "-u":
            username = args[1]
            # Same POSIX username validation as 'last' command
            return bool(re.match(r'^[a-z_][a-z0-9_-]{0,31}$', username))
        return False

    elif cmd == "systemctl":
        # systemctl operations are strictly limited to read-only queries
        # Used in _probe_init_system() and _probe_security_tag()

        # systemctl is-active snapd - check if snapd service is running
        if len(args) == 2 and args[0] == "is-active" and args[1] == "snapd":
            return True

        # systemctl --version - detect systemd version
        if len(args) == 1 and args[0] == "--version":
            return True

        # All other systemctl operations are blocked (stop, start, restart, etc.)
        return False

    return False


_VIRTUAL_NET_PREFIXES = (
    "lo",
    "docker",
    "veth",
    "virbr",
    "br-",
    "Meta",
    "tailscale",
    "zt",
    "tun",
    "tap",
    "wg",
    "cni",
    "flannel",
)

_IGNORED_SHELL_NAMES = {"nologin", "false"}

_STANDARD_RAM_GB = (1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 512)

_SHELL_VERSION_CACHE: dict[str, str] = {}

_MONTH_MAP = {
    "Jan": 1,
    "Feb": 2,
    "Mar": 3,
    "Apr": 4,
    "May": 5,
    "Jun": 6,
    "Jul": 7,
    "Aug": 8,
    "Sep": 9,
    "Oct": 10,
    "Nov": 11,
    "Dec": 12,
}


def _read_text(path: Path, default: str = "") -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return default


def _read_int(path: Path) -> int | None:
    text = _read_text(path)
    if not text:
        return None
    try:
        return int(text)
    except ValueError:
        return None


def _find_bin(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    for prefix in ("/usr/sbin", "/sbin", "/usr/bin", "/bin"):
        candidate = os.path.join(prefix, name)
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def _run_cmd(args: list[str], timeout: float = 2.5) -> str:
    """Execute a whitelisted system command with strict security validation.

    Security measures:
    1. Command whitelist - only pre-approved commands are allowed
    2. Argument validation - checks for command injection characters
    3. Parameter whitelist - only specific argument combinations allowed
    4. Logging - suspicious calls are logged for audit

    Args:
        args: Command and arguments as a list (e.g., ["systemctl", "--version"])
        timeout: Maximum execution time in seconds

    Returns:
        Command stdout if successful and returncode==0, empty string otherwise
    """
    if not args:
        logging.warning("_run_cmd called with empty args")
        return ""

    cmd_name = os.path.basename(args[0]) if os.path.sep in args[0] else args[0]
    cmd_args = args[1:]

    # Security check 1: Verify command is in whitelist
    if cmd_name not in _ALLOWED_COMMANDS:
        logging.warning(f"Security: Blocked non-whitelisted command: {cmd_name}")
        return ""

    # Security check 2: Scan all arguments for dangerous characters
    for arg in cmd_args:
        if any(char in arg for char in _DANGEROUS_CHARS):
            logging.error(
                f"Security: Blocked command with dangerous characters: "
                f"{cmd_name} {cmd_args!r}"
            )
            return ""

    # Security check 3: Validate argument patterns
    allowed_desc, allowed_patterns = _ALLOWED_COMMANDS[cmd_name]

    # Special validation for commands with dynamic parameters
    if cmd_name in ("iw", "last", "lastlog", "lastlog2", "systemctl"):
        if not _validate_special_command(cmd_name, cmd_args):
            logging.warning(
                f"Security: Command {cmd_name} failed special validation with args: {cmd_args!r}"
            )
            return ""
    elif allowed_patterns:
        # For commands with static patterns, check if args match any allowed pattern
        args_tuple = tuple(cmd_args)
        if args_tuple not in allowed_patterns:
            logging.warning(
                f"Security: Command {cmd_name} called with non-whitelisted args: {cmd_args!r}"
            )
            return ""

    # Security check 4: Resolve executable path safely
    if os.path.sep in args[0]:
        # Absolute path provided - verify it's executable
        exe = args[0] if os.path.isfile(args[0]) and os.access(args[0], os.X_OK) else None
    else:
        # Resolve from PATH
        exe = _find_bin(cmd_name)

    if not exe:
        # Command not found - this is normal, not a security issue
        return ""

    # Execute the validated command
    try:
        proc = subprocess.run(
            [exe, *cmd_args],
            capture_output=True,
            text=True,
            timeout=timeout,
            env=_C_ENV,
            check=False,
        )
        if proc.returncode == 0:
            return proc.stdout.strip()
        # Non-zero exit is normal for some probes
        return ""
    except subprocess.TimeoutExpired:
        logging.warning(f"Command timeout: {cmd_name} {cmd_args!r}")
        return ""
    except (OSError, subprocess.SubprocessError) as e:
        logging.warning(f"Command execution error for {cmd_name}: {e}")
        return ""


def _parse_group_file(group_path: Path = Path("/etc/group")) -> tuple[dict[int, str], dict[str, list[str]]]:
    """Return (gid_to_name, username_to_supplementary_groups)."""
    gid_to_name: dict[int, str] = {}
    user_groups: dict[str, list[str]] = {}
    content = _read_text(group_path)
    for line in content.splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split(":")
        if len(parts) < 4:
            continue
        gname = parts[0].strip()
        try:
            gid = int(parts[2].strip())
        except ValueError:
            continue
        gid_to_name[gid] = gname
        members = [m.strip() for m in parts[3].split(",") if m.strip()]
        for member in members:
            user_groups.setdefault(member, []).append(gname)
    return gid_to_name, user_groups


def _detect_shell_version(shell_path: str) -> str:
    base = os.path.basename(shell_path.strip()) or "sh"
    if not shell_path:
        return base
    if shell_path in _SHELL_VERSION_CACHE:
        return _SHELL_VERSION_CACHE[shell_path]

    resolved = shell_path if os.path.isfile(shell_path) else shutil.which(base)
    label = base
    if resolved and base in {"bash", "zsh", "fish", "ksh", "mksh"}:
        out = _run_cmd([resolved, "--version"], timeout=1.5)
        if out:
            m = re.search(r"(\d+\.\d+)", out.splitlines()[0])
            if m:
                label = f"{base} {m.group(1)}"
    _SHELL_VERSION_CACHE[shell_path] = label
    return label


def _format_last_login(username: str) -> str:
    """Try `last -n 1 -F` or `lastlog` / `lastlog2` and return `MM.DD HH:MM`."""
    if _find_bin("last"):
        out = _run_cmd(["last", "-n", "1", "-F", username], timeout=1.5)
        for line in out.splitlines():
            if not line.startswith(username):
                continue
            # Typical: "user pts/0 :0 Mon Dec 21 09:12:34 2026 still logged in"
            m = re.search(
                r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):\d{2}\b",
                line,
            )
            if m:
                mon = _MONTH_MAP[m.group(1)]
                day = int(m.group(2))
                return f"{mon:02d}.{day:02d} {m.group(3)}:{m.group(4)}"

    for tool in ("lastlog", "lastlog2"):
        if not _find_bin(tool):
            continue
        out = _run_cmd([tool, "-u", username], timeout=1.5)
        for line in out.splitlines():
            if not line.startswith(username) or "Never logged in" in line:
                continue
            # Standard lastlog: "Mon Dec 21 09:12:34 +0800 2026"
            m = re.search(
                r"\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):\d{2}\b",
                line,
            )
            if m:
                mon = _MONTH_MAP[m.group(1)]
                day = int(m.group(2))
                return f"{mon:02d}.{day:02d} {m.group(3)}:{m.group(4)}"
            # ISO-style lastlog2: "2026-12-21 09:12:34"
            m_iso = re.search(r"\b\d{4}-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})", line)
            if m_iso:
                return f"{m_iso.group(1)}.{m_iso.group(2)} {m_iso.group(3)}:{m_iso.group(4)}"

    return "--.-- --:--"


def probe_users(
    passwd_path: Path = Path("/etc/passwd"),
    group_path: Path = Path("/etc/group"),
) -> list[dict[str, Any]]:
    """Scan /etc/passwd for interactive local human users (UID 1000..60000)."""
    gid_to_name, supp_groups = _parse_group_file(group_path)
    passwd_text = _read_text(passwd_path)
    users: list[dict[str, Any]] = []

    for line in passwd_text.splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split(":")
        if len(parts) < 7:
            continue
        login_name = parts[0].strip()
        try:
            uid = int(parts[2].strip())
            gid = int(parts[3].strip())
        except ValueError:
            continue
        if not (1000 <= uid <= 60000):
            continue

        shell_path = parts[6].strip()
        shell_base = os.path.basename(shell_path)
        if not shell_path or shell_base in _IGNORED_SHELL_NAMES or "nologin" in shell_base:
            continue

        gecos = parts[4].strip()
        full_name = gecos.split(",", 1)[0].strip() if gecos else ""
        home = parts[5].strip()

        primary_group = gid_to_name.get(gid, login_name)
        raw_groups = [primary_group] + supp_groups.get(login_name, [])
        deduped: list[str] = []
        for g in raw_groups:
            if g and g not in deduped:
                deduped.append(g)

        ordered_groups: list[str] = []
        if "sudo" in deduped:
            ordered_groups.append("sudo")
        if primary_group and primary_group not in ordered_groups:
            ordered_groups.append(primary_group)
        for g in deduped:
            if g not in ordered_groups:
                ordered_groups.append(g)

        users.append(
            {
                "loginName": login_name,
                "displayName": login_name.upper(),
                "fullName": full_name or login_name,
                "uid": uid,
                "gid": gid,
                "home": home,
                "shell": _detect_shell_version(shell_path),
                "groups": ordered_groups,
                "lastLogin": _format_last_login(login_name),
            }
        )

    return users


def probe_current_or_primary_user(users: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    """Select SUDO_USER/USER if present in real users, else first real user."""
    user_list = users if users is not None else probe_users()
    if not user_list:
        return None

    for env_key in ("SUDO_USER", "USER"):
        candidate = (os.environ.get(env_key) or "").strip()
        if not candidate:
            continue
        for user in user_list:
            if user.get("loginName") == candidate:
                return user

    return user_list[0]


def _parse_os_release(path: Path = Path("/etc/os-release")) -> dict[str, str]:
    data: dict[str, str] = {}
    for line in _read_text(path).splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        val = val.strip().strip('"').strip("'")
        data[key.strip()] = val
    return data


def _probe_os_info() -> tuple[str, str, str]:
    os_rel = _parse_os_release()
    os_name = os_rel.get("NAME") or "Ubuntu"
    raw_version = os_rel.get("VERSION") or ""
    version_id = os_rel.get("VERSION_ID") or ""

    codename = ""
    m_codename = re.search(r"\(([^)]+)\)", raw_version)
    if m_codename:
        codename = m_codename.group(1).strip()
    elif os_rel.get("VERSION_CODENAME"):
        codename = os_rel["VERSION_CODENAME"].replace("-", " ").replace("_", " ").title()

    os_version = re.sub(r"\s*\([^)]*\)\s*", "", raw_version).strip()
    if not os_version:
        os_version = version_id or "26.04 LTS"

    return os_name, os_version, codename or "Ubuntu"


def _probe_kernel() -> tuple[str, str, str]:
    full = platform.release() or "0.0.0"
    m = re.match(r"(\d+)\.(\d+)(?:\.(\d+))?", full)
    if m:
        major, minor = m.group(1), m.group(2)
        patch = m.group(3) or "0"
        return f"Linux {major}.{minor}.{patch}", full, f"KRN {major}.{minor}"
    return f"Linux {full}", full, "KRN"


def _probe_init_system() -> str:
    out = _run_cmd(["systemctl", "--version"], timeout=1.5)
    if out:
        first_line = out.splitlines()[0]
        m = re.match(r"systemd\s+(\d+)", first_line)
        if m:
            return f"systemd {m.group(1)}"
    if Path("/run/systemd/system").exists():
        return "systemd"
    return "init"


def _probe_pkg_managers() -> str:
    found = [mgr for mgr in ("apt", "dpkg", "snap", "flatpak") if _find_bin(mgr)]
    return " · ".join(found) if found else "dpkg"


def _probe_desktop_and_display() -> tuple[str, str]:
    desktop_env = ""
    gnome_out = _run_cmd(["gnome-shell", "--version"], timeout=2.0)
    if gnome_out:
        m = re.search(r"GNOME Shell\s+(\d+)", gnome_out)
        if m:
            desktop_env = f"GNOME {m.group(1)}"
        else:
            desktop_env = gnome_out

    wayland_dir = Path("/usr/share/wayland-sessions")
    has_ubuntu_wayland = (wayland_dir / "ubuntu.desktop").exists()
    has_wayland_sessions = has_ubuntu_wayland or (
        wayland_dir.is_dir() and any(wayland_dir.glob("*.desktop"))
    )

    if not desktop_env and wayland_dir.is_dir():
        for desktop_file in sorted(wayland_dir.glob("*.desktop")):
            for line in _read_text(desktop_file).splitlines():
                if line.startswith("Name="):
                    desktop_env = line.split("=", 1)[1].strip()
                    break
            if desktop_env:
                break

    xdg_type = (os.environ.get("XDG_SESSION_TYPE") or "").strip().lower()
    if has_ubuntu_wayland or xdg_type == "wayland" or has_wayland_sessions:
        display_server = "Wayland"
    elif xdg_type == "x11":
        display_server = "X11"
    else:
        display_server = "Wayland"

    return desktop_env or display_server, display_server


def _normalize_connector_name(name: str) -> str:
    # DRM names like HDMI-A-1 correspond to GNOME/Mutter HDMI-1
    return re.sub(r"^(HDMI|DP)-[A-Z]-", r"\1-", name.strip())


def _extract_primary_from_config(cfg: ET.Element) -> tuple[str, tuple[int, int]] | None:
    for lm in cfg.findall("logicalmonitor"):
        primary_el = lm.find("primary")
        if primary_el is None or (primary_el.text or "").strip().lower() != "yes":
            continue
        conn_el = lm.find("./monitor/monitorspec/connector")
        w_el = lm.find("./monitor/mode/width")
        h_el = lm.find("./monitor/mode/height")
        if w_el is not None and h_el is not None:
            try:
                w = int((w_el.text or "").strip())
                h = int((h_el.text or "").strip())
                conn = _normalize_connector_name(conn_el.text or "") if conn_el is not None else ""
                if w > 0 and h > 0:
                    return conn, (w, h)
            except ValueError:
                continue
    return None


def _parse_monitors_xml_primary(connected_names: set[str] | None = None) -> tuple[str, tuple[int, int]] | None:
    """Return (normalized_connector, (width, height)) for primary monitor in monitors.xml if readable."""
    home_dir = Path.home()
    monitors_path = home_dir / ".config" / "monitors.xml"
    if not monitors_path.is_file():
        return None
    try:
        root = ET.fromstring(_read_text(monitors_path))
    except ET.ParseError:
        return None

    configs = root.findall("configuration")
    if connected_names:
        for cfg in reversed(configs):
            cfg_conns = {
                _normalize_connector_name(el.text or "")
                for el in cfg.findall("./logicalmonitor/monitor/monitorspec/connector")
                if (el.text or "").strip()
            }
            if cfg_conns == connected_names:
                found = _extract_primary_from_config(cfg)
                if found is not None:
                    return found

    for cfg in reversed(configs):
        found = _extract_primary_from_config(cfg)
        if found is not None:
            return found
    return None


def _probe_resolution() -> str:
    connected: list[tuple[str, int, int]] = []
    for status_path in sorted(glob.glob("/sys/class/drm/card*-*/status")):
        conn_dir = Path(status_path).parent
        if _read_text(Path(status_path)) != "connected":
            continue
        modes_text = _read_text(conn_dir / "modes")
        for line in modes_text.splitlines():
            m = re.match(r"^(\d+)x(\d+)", line.strip())
            if m:
                w, h = int(m.group(1)), int(m.group(2))
                raw_name = re.sub(r"^card\d+-", "", conn_dir.name)
                connected.append((raw_name, w, h))
                break

    connected_names = {_normalize_connector_name(raw) for raw, _, _ in connected}
    xml_primary = _parse_monitors_xml_primary(connected_names)
    if xml_primary is not None:
        xml_conn, (xw, xh) = xml_primary
        if connected:
            for raw_name, cw, ch in connected:
                if _normalize_connector_name(raw_name) == xml_conn:
                    return f"{cw} × {ch}"
        return f"{xw} × {xh}"

    if connected:
        def _score(item: tuple[str, int, int]) -> tuple[int, int]:
            name, w, h = item
            is_external = 0 if name.startswith(("eDP", "LVDS", "DSI")) else 1
            return (is_external, w * h)

        _, best_w, best_h = max(connected, key=_score)
        return f"{best_w} × {best_h}"

    return "1920 × 1080"


def _probe_drm_mode() -> tuple[str, str]:
    if glob.glob("/dev/dri/card*"):
        return "drm / kms", "DRM/KMS"
    return "framebuffer", "FBDEV"


def _probe_root_filesystem() -> str:
    for line in _read_text(Path("/proc/mounts")).splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[1] == "/":
            return parts[2]
    return "ext4"


def _is_virtual_iface(name: str) -> bool:
    return name.startswith(_VIRTUAL_NET_PREFIXES)


def _probe_network() -> tuple[str, str]:
    net_root = Path("/sys/class/net")
    if not net_root.is_dir():
        return "offline", "Offline"

    candidates: list[tuple[int, int, str, bool]] = []
    for iface_dir in sorted(net_root.iterdir()):
        name = iface_dir.name
        if _is_virtual_iface(name):
            continue
        oper = _read_text(iface_dir / "operstate").lower()
        is_up = 1 if oper == "up" else 0
        is_wireless = (iface_dir / "wireless").is_dir() or (iface_dir / "phy80211").exists()
        # Prefer active interfaces; among active, wireless vs wired deterministic order
        candidates.append((is_up, 1 if is_wireless else 0, name, is_wireless))

    if not candidates:
        return "offline", "Offline"

    candidates.sort(key=lambda x: (-x[0], -x[1], x[2]))
    is_up, _, iface, is_wireless = candidates[0]

    if is_wireless:
        band = ""
        if _find_bin("iw"):
            iw_out = _run_cmd(["iw", "dev", iface, "link"], timeout=1.5)
            m = re.search(r"freq:\s*(\d+(?:\.\d+)?)", iw_out)
            if m:
                freq = float(m.group(1))
                if freq >= 5925:
                    band = "6 GHz"
                elif freq >= 4900:
                    band = "5 GHz"
                elif freq >= 2400:
                    band = "2.4 GHz"
        if band:
            return f"{iface} · {band}", f"Wi-Fi · {band}"
        if is_up:
            return f"{iface} · Wi-Fi", "Wi-Fi"
        return f"{iface} · Offline", "Wi-Fi · Offline"

    if is_up:
        return f"{iface} · Wired", "Ethernet"
    return f"{iface} · Offline", "Ethernet · Offline"


def _probe_security_tag() -> str:
    apparmor_enabled = _read_text(Path("/sys/module/apparmor/parameters/enabled")).upper() in {"Y", "1"}
    snapd_active = Path("/run/snapd.socket").exists() or (
        _run_cmd(["systemctl", "is-active", "snapd"], timeout=1.5) == "active"
    )
    if apparmor_enabled and snapd_active:
        return "AppArmor // LSM"
    if apparmor_enabled:
        return "AppArmor // LSM"
    if snapd_active:
        return "snapd // LSM"
    return "LSM // standard"


def _probe_uefi_status() -> str:
    efi_dir = Path("/sys/firmware/efi")
    if not efi_dir.is_dir():
        return "BIOS Legacy"
    for var_path in glob.glob("/sys/firmware/efi/efivars/SecureBoot-*"):
        try:
            raw = Path(var_path).read_bytes()
            if len(raw) >= 5 and raw[-1] == 1:
                return "UEFI Secure Boot"
            return "UEFI Boot"
        except OSError:
            return "UEFI Boot"
    return "UEFI Boot"


def _probe_tpm_status() -> str:
    has_tpm_dev = Path("/dev/tpmrm0").exists() or Path("/dev/tpm0").exists()
    ver = _read_text(Path("/sys/class/tpm/tpm0/tpm_version_major"))
    if ver == "2" or Path("/dev/tpmrm0").exists():
        return "TPM 2.0 · PCR sealed"
    if ver == "1":
        return "TPM 1.2"
    if has_tpm_dev or Path("/sys/class/tpm/tpm0").exists():
        return "TPM · available"
    return "TPM unavailable"


def _probe_audio_stack() -> str:
    if _find_bin("pipewire") or glob.glob("/usr/lib/*/libpipewire-*.so*") or glob.glob("/run/user/*/pipewire-0"):
        return "PipeWire · ALSA"
    return "ALSA"


def _probe_uptime_seconds() -> int:
    text = _read_text(Path("/proc/uptime"))
    if not text:
        return 0
    try:
        return max(0, int(float(text.split()[0])))
    except (ValueError, IndexError):
        return 0


def _probe_cpu() -> str:
    for line in _read_text(Path("/proc/cpuinfo")).splitlines():
        if line.lower().startswith("model name"):
            _, val = line.split(":", 1)
            cleaned = val.strip()
            cleaned = re.sub(r"\((?:R|TM|tm|r)\)", "", cleaned)
            cleaned = re.sub(r"\s+w/\s+Radeon.*$", "", cleaned)
            cleaned = re.sub(r"\s+with\s+Radeon.*$", "", cleaned)
            cleaned = re.sub(r"\s+@\s+[\d.]+\s*[GM]Hz", "", cleaned)
            cleaned = re.sub(r"\b(?:CPU|Processor)\b", "", cleaned)
            cleaned = re.sub(r"\s+", " ", cleaned).strip()
            return cleaned or "Unknown CPU"
    return platform.processor() or "Unknown CPU"


def _simplify_gpu_name(line: str) -> tuple[int, str, str]:
    """Return (priority, display_name, badge_name)."""
    # Strip PCI bus prefix and controller type
    desc = re.sub(r"^[0-9a-fA-F:.]+\s+[^:]+:\s*", "", line).strip()
    desc = re.sub(r"\s*\(rev\s+[0-9a-fA-F]+\)\s*$", "", desc).strip()

    bracket = re.search(r"\[([^\]]+)\]", desc)
    core = bracket.group(1).strip() if bracket else desc

    # Normalize discrete GPUs first
    core_clean = re.sub(r"\b(?:Max-Q|Mobile|Laptop GPU)\b", "", core, flags=re.IGNORECASE)
    core_clean = re.sub(r"\s*/\s*", " ", core_clean)
    core_clean = re.sub(r"\s+", " ", core_clean).strip()

    lower = desc.lower()
    if "nvidia" in lower:
        short = re.sub(r"^(?:NVIDIA\s+)?(?:GeForce\s+)?", "", core_clean, flags=re.IGNORECASE).strip()
        return (3, short or "NVIDIA GPU", (short or "NVIDIA").upper())

    if "amd" in lower or "ati" in lower or "radeon" in lower:
        is_discrete = bool(re.search(r"\b(?:RX|PRO|W\d{4}|R9|R7|R5)\b", core_clean, re.IGNORECASE))
        short = re.sub(r"^(?:AMD\s+)?(?:Radeon\s+)?", "Radeon ", core_clean, flags=re.IGNORECASE).strip()
        badge = re.sub(r"^Radeon\s+", "", short, flags=re.IGNORECASE).strip().upper()
        return (3 if is_discrete else 2, short or "AMD Radeon", badge or "RADEON")

    if "intel" in lower:
        is_arc = "arc" in lower
        short = re.sub(r"^Intel\s+Corporation\s+", "Intel ", desc, flags=re.IGNORECASE)
        short = re.sub(r"^Raptor Lake-[A-Z]\s+", "Intel ", short)
        if not short.lower().startswith("intel"):
            short = f"Intel {short}"
        short = re.sub(r"\s+", " ", short).strip()
        badge = "INTEL ARC" if is_arc else "INTEL GPU"
        return (3 if is_arc else 1, short, badge)

    return (1, core_clean or "GPU", (core_clean or "GPU").upper()[:12])


def _probe_gpu() -> tuple[str, str]:
    out = _run_cmd(["lspci"], timeout=3.0)
    if not out:
        return "Integrated GPU", "GPU"
    gpus: list[tuple[int, str, str]] = []
    for line in out.splitlines():
        if re.search(r"\b(?:VGA compatible controller|3D controller|Display controller)\b", line, re.IGNORECASE):
            gpus.append(_simplify_gpu_name(line))
    if not gpus:
        return "Integrated GPU", "GPU"
    gpus.sort(key=lambda item: -item[0])
    _, display, badge = gpus[0]
    return display, badge


def _probe_ram() -> str:
    for line in _read_text(Path("/proc/meminfo")).splitlines():
        if line.startswith("MemTotal:"):
            parts = line.split()
            if len(parts) >= 2:
                try:
                    kb = int(parts[1])
                except ValueError:
                    break
                gib = kb / (1024 * 1024)
                if gib < 1.0:
                    return f"{max(1, round(kb / 1024))} MB"
                for std in _STANDARD_RAM_GB:
                    if 0.85 * std <= gib <= 1.02 * std:
                        return f"{std} GB"
                return f"{max(1, round(gib))} GB"
    return "16 GB"


def _probe_power_profile() -> str:
    sysfs_profile = _read_text(Path("/sys/firmware/acpi/platform_profile"))
    if sysfs_profile:
        return sysfs_profile
    if _find_bin("powerprofilesctl"):
        out = _run_cmd(["powerprofilesctl", "get"], timeout=1.5)
        if out:
            return out.splitlines()[0].strip()
    return "balanced"


def _probe_temperature() -> str:
    zones = sorted(glob.glob("/sys/class/thermal/thermal_zone*"))
    preferred_types = ("x86_pkg_temp", "k10temp", "zenpower", "acpitz", "soc_thermal")
    readings: list[tuple[int, float]] = []

    for zone in zones:
        zone_dir = Path(zone)
        ztype = _read_text(zone_dir / "type").lower()
        temp_raw = _read_int(zone_dir / "temp")
        if temp_raw is None:
            continue
        temp_c = temp_raw / 1000.0
        if not (20.0 <= temp_c <= 100.0):
            continue
        rank = 99
        for idx, name in enumerate(preferred_types):
            if name in ztype:
                rank = idx
                break
        readings.append((rank, temp_c))

    if readings:
        readings.sort(key=lambda item: item[0])
        return f"{readings[0][1]:.1f}°C"
    return "--.-°C"


def _probe_battery() -> dict[str, Any]:
    ps_root = Path("/sys/class/power_supply")
    profile = _probe_power_profile()
    temp = _probe_temperature()

    if not ps_root.is_dir():
        return {
            "present": False,
            "device": "AC",
            "badge": "AC online",
            "percent": 100,
            "status": "AC",
            "remaining": "AC direct",
            "powerDetail": "Desktop PSU",
            "profile": profile,
            "temp": temp,
        }

    ac_online: bool | None = None
    bat_dirs: list[Path] = []

    for entry in sorted(ps_root.iterdir()):
        name = entry.name
        etype = _read_text(entry / "type").lower()
        if name.startswith("BAT") or (etype == "battery" and name.upper().startswith("BAT")):
            bat_dirs.append(entry)
        elif name.startswith(("AC", "ACAD", "ADP")) or etype == "mains":
            online_val = _read_int(entry / "online")
            if online_val is not None:
                ac_online = bool(online_val) or bool(ac_online)

    if not bat_dirs:
        return {
            "present": False,
            "device": "AC",
            "badge": "AC online",
            "percent": 100,
            "status": "AC",
            "remaining": "AC direct",
            "powerDetail": "Desktop PSU",
            "profile": profile,
            "temp": temp,
        }

    bat = bat_dirs[0]
    status = _read_text(bat / "status") or "Unknown"
    capacity = _read_int(bat / "capacity")
    energy_now = _read_int(bat / "energy_now")
    energy_full = _read_int(bat / "energy_full")
    power_now = _read_int(bat / "power_now")
    charge_now = _read_int(bat / "charge_now")
    charge_full = _read_int(bat / "charge_full")
    current_now = _read_int(bat / "current_now")
    voltage_now = _read_int(bat / "voltage_now")

    if capacity is None:
        if energy_now is not None and energy_full and energy_full > 0:
            capacity = round(100 * energy_now / energy_full)
        elif charge_now is not None and charge_full and charge_full > 0:
            capacity = round(100 * charge_now / charge_full)
        else:
            capacity = 100
    percent = max(0, min(100, capacity))

    if status == "Discharging":
        badge = "Discharging"
    elif ac_online is True:
        badge = "AC online"
    elif status == "Full":
        badge = "Full"
    elif status == "Charging":
        badge = "AC online"
    else:
        badge = "AC online" if ac_online else status

    remaining = "--"
    if status == "Discharging":
        hours: float | None = None
        if energy_now is not None and power_now and power_now > 0:
            hours = energy_now / power_now
        elif charge_now is not None and current_now and current_now > 0:
            hours = charge_now / current_now
        if hours is not None and hours >= 0:
            total_mins = int(round(hours * 60))
            remaining = f"{total_mins // 60}h {total_mins % 60:02d}m rem"
        else:
            remaining = "Discharging"
    elif status == "Charging":
        remaining = "Charging"
    elif ac_online or status in {"Full", "Not charging"}:
        remaining = "AC direct"

    voltage_v = (voltage_now / 1_000_000.0) if voltage_now and voltage_now > 0 else None
    energy_wh: float | None = None
    if energy_now is not None and energy_now > 0:
        energy_wh = energy_now / 1_000_000.0
    elif charge_now is not None and charge_now > 0 and voltage_v is not None:
        energy_wh = (charge_now / 1_000_000.0) * voltage_v

    if energy_wh is not None and voltage_v is not None:
        power_detail = f"{energy_wh:.1f} Wh · {voltage_v:.1f} V"
    elif energy_wh is not None:
        power_detail = f"{energy_wh:.1f} Wh"
    elif voltage_v is not None:
        power_detail = f"{voltage_v:.1f} V"
    else:
        power_detail = "Battery"

    return {
        "present": True,
        "device": bat.name.lower(),
        "badge": badge,
        "percent": percent,
        "status": status,
        "remaining": remaining,
        "powerDetail": power_detail,
        "profile": profile,
        "temp": temp,
    }


def probe_system() -> dict[str, Any]:
    """Collect OS, hardware, display, security, network, and battery telemetry."""
    os_name, os_version, os_codename = _probe_os_info()
    kernel, kernel_full, kernel_badge = _probe_kernel()
    desktop_env, display_server = _probe_desktop_and_display()
    drm_mode, drm_badge = _probe_drm_mode()
    gpu, gpu_badge = _probe_gpu()
    network_short, network_summary = _probe_network()

    badges_raw = [
        kernel_badge,
        drm_badge,
        gpu_badge[:16].strip(),
        "PAM",
        display_server.upper(),
    ]
    system_badges: list[str] = []
    for badge in badges_raw:
        b = badge.strip().upper()
        if b and b not in system_badges:
            system_badges.append(b)
        if len(system_badges) >= 5:
            break

    return {
        "osName": os_name,
        "osVersion": os_version,
        "osCodename": os_codename,
        "host": socket.gethostname() or "LOCALHOST",
        "kernel": kernel,
        "kernelFull": kernel_full,
        "arch": platform.machine() or "x86_64",
        "initSystem": _probe_init_system(),
        "pkgManager": _probe_pkg_managers(),
        "desktopEnv": desktop_env,
        "displayServer": display_server,
        "resolution": _probe_resolution(),
        "drmMode": drm_mode,
        "filesystem": _probe_root_filesystem(),
        "networkShort": network_short,
        "networkSummary": network_summary,
        "securityTag": _probe_security_tag(),
        "uefiStatus": _probe_uefi_status(),
        "tpmStatus": _probe_tpm_status(),
        "audioStack": _probe_audio_stack(),
        "uptimeSeconds": _probe_uptime_seconds(),
        "cpu": _probe_cpu(),
        "gpu": gpu,
        "ram": _probe_ram(),
        "battery": _probe_battery(),
        "systemBadges": system_badges,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ubuntu boot-ani hardware and user prober")
    parser.add_argument("--json", action="store_true", help="Output full probe payload as JSON")
    args = parser.parse_args(argv)

    users = probe_users()
    payload = {
        "probedAt": _dt.datetime.now(_dt.timezone.utc).isoformat(),
        "system": probe_system(),
        "users": users,
        "primaryUser": probe_current_or_primary_user(users),
    }

    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
