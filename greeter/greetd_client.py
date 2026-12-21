"""Pure standard-library client for the greetd Unix-socket IPC protocol."""

from __future__ import annotations

import configparser
import json
import os
from pathlib import Path
import re
import shlex
import socket
import struct
import threading
from typing import Any, Sequence

DEFAULT_TIMEOUT = 10.0
MAX_FRAME_SIZE = 1024 * 1024
MAX_AUTH_STEPS = 8

DEFAULT_WAYLAND_DIRS: tuple[Path, ...] = (Path("/usr/share/wayland-sessions"),)
DEFAULT_XSESSION_DIRS: tuple[Path, ...] = (Path("/usr/share/xsessions"),)
DEFAULT_SESSION_CMD: tuple[str, ...] = ("gnome-session", "--session=ubuntu")

_FIELD_CODE_RE = re.compile(r"%(.)")
_STRIPPED_FIELD_CODES = frozenset("fFuUdDnNickvm")
_SAFE_SESSION_RE = re.compile(r"^[A-Za-z0-9._-]+$")


class GreetdError(RuntimeError):
    """Raised when greetd IPC transport or protocol handling fails."""

    def __init__(
        self,
        message: str,
        *,
        error_type: str | None = None,
        description: str = "",
    ) -> None:
        # 🔒 安全修复: 存储详细错误信息供日志记录，但避免直接暴露给用户
        super().__init__(message)
        self.error_type = error_type
        self.description = description


def _recv_exact(sock: socket.socket, size: int) -> bytes:
    """Read exactly `size` bytes from `sock`, raising on EOF."""
    # 🔒 安全修复: 通用错误消息避免暴露连接细节
    buf = bytearray()
    while len(buf) < size:
        chunk = sock.recv(size - len(buf))
        if not chunk:
            raise GreetdError("Connection closed by greetd. See system logs for details.")
        buf.extend(chunk)
    return bytes(buf)


def _send_frame(sock: socket.socket, payload: dict[str, Any]) -> None:
    """Serialize `payload` as UTF-8 JSON with a native-endian uint32 length prefix."""
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(encoded) > MAX_FRAME_SIZE:
        # 🔒 安全修复: 详细日志供管理员，通用错误消息给用户
        import logging
        logging.getLogger(__name__).error("Outgoing greetd frame exceeds limit (%d bytes)", len(encoded))
        raise GreetdError("Outgoing greetd frame exceeds limit. See system logs for details.")
    header = struct.pack("=I", len(encoded))
    sock.sendall(header + encoded)


def _recv_frame(sock: socket.socket) -> dict[str, Any]:
    """Receive one length-prefixed UTF-8 JSON object from `sock`."""
    raw_header = _recv_exact(sock, 4)
    (frame_len,) = struct.unpack("=I", raw_header)
    if frame_len == 0 or frame_len > MAX_FRAME_SIZE:
        # 🔒 安全修复: 详细日志供管理员，通用错误消息给用户
        import logging
        logging.getLogger(__name__).error("Invalid greetd frame length: %d", frame_len)
        raise GreetdError("Invalid greetd frame. See system logs for details.")
    raw_body = _recv_exact(sock, frame_len)
    try:
        decoded = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        # 🔒 安全修复: 详细日志供管理员，通用错误消息给用户
        import logging
        logging.getLogger(__name__).error("Malformed JSON from greetd: %s", exc)
        raise GreetdError("Malformed JSON from greetd. See system logs for details.") from exc
    if not isinstance(decoded, dict):
        # 🔒 安全修复: 通用错误消息
        raise GreetdError("Unexpected non-object JSON payload from greetd. See system logs for details.")
    return decoded


class GreetdClient:
    """Thread-safe client for `greetd`'s native-endian uint32 + JSON Unix socket IPC."""

    def __init__(
        self,
        sock_path: str | os.PathLike[str] | None = None,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> None:
        self._explicit_sock_path = os.fspath(sock_path) if sock_path is not None else None
        self.timeout = float(timeout)
        self._sock: socket.socket | None = None
        self._lock = threading.Lock()
        self.authenticated = False
        self.session_active = False

    @property
    def sock_path(self) -> str:
        """Resolve the target Unix socket path (constructor arg or `$GREETD_SOCK`)."""
        path = self._explicit_sock_path
        if path is None:
            path = os.environ.get("GREETD_SOCK", "")
        return path.strip()

    def _connect_locked(self) -> socket.socket:
        if self._sock is not None:
            return self._sock
        path = self.sock_path
        if not path:
            raise GreetdError("GREETD_SOCK is not set")
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        try:
            sock.connect(path)
        except OSError as exc:
            sock.close()
            # 🔒 安全修复: 详细错误记录到日志，但不向用户暴露socket路径
            import logging
            logging.getLogger(__name__).error("Failed to connect to greetd socket %s: %s", path, exc)
            raise GreetdError("Failed to connect to greetd. See system logs for details.") from exc
        self._sock = sock
        return sock

    def _close_locked(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None

    def connect(self) -> None:
        """Eagerly establish the Unix socket connection."""
        with self._lock:
            self._connect_locked()

    def close(self) -> None:
        """Close the socket connection and reset local session flags."""
        with self._lock:
            self._close_locked()
            self.authenticated = False
            self.session_active = False

    def __enter__(self) -> GreetdClient:
        self.connect()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _request_locked(self, payload: dict[str, Any]) -> dict[str, Any]:
        sock = self._connect_locked()
        try:
            _send_frame(sock, payload)
            return _recv_frame(sock)
        except GreetdError:
            self._close_locked()
            raise
        except TimeoutError as exc:
            self._close_locked()
            # 🔒 安全修复: 通用错误消息
            raise GreetdError("greetd IPC timed out. See system logs for details.") from exc
        except OSError as exc:
            self._close_locked()
            # 🔒 安全修复: 通用错误消息
            raise GreetdError("greetd IPC transport error. See system logs for details.") from exc

    def _create_session_locked(self, username: str) -> dict[str, Any]:
        self.authenticated = False
        resp = self._request_locked({"type": "create_session", "username": str(username)})
        resp_type = resp.get("type")
        if resp_type == "success":
            self.session_active = True
            self.authenticated = True
        elif resp_type == "error":
            self.session_active = False
            self.authenticated = False
        else:
            self.session_active = True
        return resp

    def _post_auth_response_locked(self, response: str | None) -> dict[str, Any]:
        resp = self._request_locked(
            {"type": "post_auth_message_response", "response": response}
        )
        resp_type = resp.get("type")
        if resp_type == "success":
            self.authenticated = True
        elif resp_type == "error":
            self.authenticated = False
        return resp

    def _cancel_session_locked(self) -> dict[str, Any]:
        try:
            return self._request_locked({"type": "cancel_session"})
        finally:
            self.authenticated = False
            self.session_active = False

    def _safe_cancel_locked(self) -> None:
        try:
            if self._sock is not None:
                self._request_locked({"type": "cancel_session"})
        except GreetdError:
            self._close_locked()
        finally:
            self.authenticated = False
            self.session_active = False

    def create_session(self, username: str) -> dict[str, Any]:
        """Begin a greetd session for `username`."""
        with self._lock:
            return self._create_session_locked(username)

    def post_auth_message_response(self, response: str | None) -> dict[str, Any]:
        """Reply to a pending `auth_message` challenge from greetd."""
        with self._lock:
            return self._post_auth_response_locked(response)

    def start_session(
        self,
        cmd: Sequence[str],
        env: Sequence[str] | None = None,
    ) -> dict[str, Any]:
        """Request that greetd launch `cmd` with environment entries `env`."""
        cmd_list = [str(part) for part in cmd]
        if not cmd_list or not cmd_list[0]:
            raise GreetdError("Session command cannot be empty")
        env_list = [str(entry) for entry in (env or ())]
        with self._lock:
            resp = self._request_locked(
                {"type": "start_session", "cmd": cmd_list, "env": env_list}
            )
            if resp.get("type") == "success":
                self.session_active = False
            return resp

    def cancel_session(self) -> dict[str, Any]:
        """Cancel the current greetd session and clear authentication state."""
        with self._lock:
            return self._cancel_session_locked()

    def authenticate_password(self, username: str, password: str) -> tuple[bool, str]:
        """Run the full password authentication state machine against greetd."""
        clean_user = str(username or "").strip()
        if not clean_user:
            return False, "USERNAME REQUIRED"

        with self._lock:
            if self.session_active:
                self._safe_cancel_locked()
            self.authenticated = False

            info_messages: list[str] = []
            error_messages: list[str] = []

            try:
                resp = self._create_session_locked(clean_user)
                for _ in range(MAX_AUTH_STEPS):
                    resp_type = resp.get("type")
                    if resp_type == "success":
                        self.authenticated = True
                        return True, "ACCESS GRANTED"
                    if resp_type == "error":
                        self._safe_cancel_locked()
                        return False, _format_greetd_error(resp, error_messages)
                    if resp_type != "auth_message":
                        self._safe_cancel_locked()
                        return False, f"UNEXPECTED RESPONSE: {resp_type or 'UNKNOWN'}"

                    msg_type = str(resp.get("auth_message_type", ""))
                    msg_text = str(resp.get("auth_message", "")).strip()
                    if msg_type == "secret":
                        resp = self._post_auth_response_locked(str(password))
                    elif msg_type == "visible":
                        resp = self._post_auth_response_locked("")
                    elif msg_type in ("info", "error"):
                        if msg_text:
                            if msg_type == "error":
                                error_messages.append(msg_text)
                            else:
                                info_messages.append(msg_text)
                        resp = self._post_auth_response_locked(None)
                    else:
                        self._safe_cancel_locked()
                        return False, f"UNSUPPORTED AUTH MESSAGE: {msg_type or 'UNKNOWN'}"

                # Check the response produced by the final auth step before failing.
                final_type = resp.get("type")
                if final_type == "success":
                    self.authenticated = True
                    return True, "ACCESS GRANTED"
                if final_type == "error":
                    self._safe_cancel_locked()
                    return False, _format_greetd_error(resp, error_messages)

                self._safe_cancel_locked()
                detail = error_messages[-1] if error_messages else (
                    info_messages[-1] if info_messages else "AUTH STEP LIMIT EXCEEDED"
                )
                return False, detail
            except GreetdError as exc:
                self._close_locked()
                self.authenticated = False
                self.session_active = False
                return False, str(exc) or "GREETD IPC ERROR"


def _format_greetd_error(resp: dict[str, Any], error_messages: list[str]) -> str:
    error_type = str(resp.get("error_type", "")).strip()
    description = str(resp.get("description", "")).strip()
    if error_type == "auth_error":
        return "INVALID CREDENTIALS"
    if description:
        return description
    if error_messages:
        return error_messages[-1]
    return "AUTHENTICATION FAILED"


def _strip_field_codes(tokens: list[str]) -> list[str]:
    """Remove Freedesktop Exec field codes (%f, %u, %F, %U, etc.) and unescape %%."""
    cleaned: list[str] = []
    for token in tokens:
        if len(token) == 2 and token[0] == "%" and token[1] in _STRIPPED_FIELD_CODES:
            continue

        def _replace(match: re.Match[str]) -> str:
            code = match.group(1)
            if code == "%":
                return "%"
            if code in _STRIPPED_FIELD_CODES:
                return ""
            return match.group(0)

        stripped = _FIELD_CODE_RE.sub(_replace, token)
        if stripped:
            cleaned.append(stripped)
    return cleaned


def _parse_desktop_file(desktop_path: Path) -> tuple[list[str], list[str]] | None:
    """Return `(cmd, desktop_names)` from a `.desktop` file, or None if invalid."""
    parser = configparser.ConfigParser(interpolation=None)
    parser.optionxform = str  # type: ignore[method-assign]
    try:
        read_files = parser.read(desktop_path, encoding="utf-8")
    except (OSError, configparser.Error, UnicodeDecodeError):
        return None
    if not read_files or not parser.has_section("Desktop Entry"):
        return None

    raw_exec = parser.get("Desktop Entry", "Exec", fallback="").strip()
    if not raw_exec:
        return None
    try:
        tokens = shlex.split(raw_exec)
    except ValueError:
        return None
    cmd = _strip_field_codes(tokens)
    if not cmd:
        return None

    raw_names = parser.get("Desktop Entry", "DesktopNames", fallback="").strip()
    desktop_names = [part.strip() for part in raw_names.split(";") if part.strip()]
    return cmd, desktop_names


def _build_session_env(
    session_stem: str,
    cmd: list[str],
    desktop_names: list[str],
    is_wayland: bool,
) -> list[str]:
    session_type = "wayland" if is_wayland else "x11"
    env = [f"XDG_SESSION_TYPE={session_type}"]
    if desktop_names:
        current_desktop = ":".join(desktop_names)
        env.append(f"XDG_CURRENT_DESKTOP={current_desktop}")
    elif is_wayland and (
        session_stem == "ubuntu" or "gnome-session" in os.path.basename(cmd[0]).lower()
    ):
        env.append("XDG_CURRENT_DESKTOP=ubuntu:GNOME")
    env.append(f"XDG_SESSION_DESKTOP={session_stem}")
    env.append(f"DESKTOP_SESSION={session_stem}")
    return env


def resolve_session_command(
    session_name: str,
    *,
    wayland_dirs: Sequence[Path] = DEFAULT_WAYLAND_DIRS,
    xsession_dirs: Sequence[Path] = DEFAULT_XSESSION_DIRS,
) -> tuple[list[str], list[str]]:
    """Resolve a desktop session name to `(cmd, env)` for `greetd.start_session`."""
    raw = str(session_name or "").strip()
    safe_name = raw if raw and _SAFE_SESSION_RE.match(raw) and ".." not in raw else "ubuntu"

    candidates: list[tuple[Path, str, bool]] = []
    for directory in wayland_dirs:
        candidates.append((Path(directory) / f"{safe_name}.desktop", safe_name, True))
    if safe_name != "ubuntu":
        for directory in wayland_dirs:
            candidates.append((Path(directory) / "ubuntu.desktop", "ubuntu", True))
    else:
        # Ensure ubuntu.desktop is still checked once without duplicating.
        pass
    for directory in xsession_dirs:
        candidates.append((Path(directory) / f"{safe_name}.desktop", safe_name, False))

    for desktop_path, stem, is_wayland in candidates:
        if not desktop_path.is_file():
            continue
        parsed = _parse_desktop_file(desktop_path)
        if parsed is None:
            continue
        cmd, desktop_names = parsed
        env = _build_session_env(stem, cmd, desktop_names, is_wayland=is_wayland)
        return cmd, env

    fallback_cmd = list(DEFAULT_SESSION_CMD)
    fallback_env = _build_session_env(
        "ubuntu", fallback_cmd, ["ubuntu", "GNOME"], is_wayland=True
    )
    return fallback_cmd, fallback_env
