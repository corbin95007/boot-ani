#!/usr/bin/env python3
"""Native WebKitGTK + greetd IPC host for Ubuntu boot-ani.

Automatically selects WebKit 6.0 (GTK4) when available and seamlessly falls
back to WebKit2 4.1 (GTK3) when the GTK4 WebKit typelib is not installed.
"""

from __future__ import annotations

import argparse
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import threading
import time
from typing import Any, Callable
from urllib.parse import unquote, urlencode, urlsplit

if __package__ in (None, ""):
    _PROJECT_ROOT_STR = str(Path(__file__).resolve().parent.parent)
    if _PROJECT_ROOT_STR not in sys.path:
        sys.path.insert(0, _PROJECT_ROOT_STR)

from greeter import config_store, greetd_client

LOGGER = logging.getLogger("boot-ani-host")

PREVIEW_WINDOW_TITLE = "boot-ani Preview / 开机动画预览"
THEME_BG_COLORS = {
    "dark": "#141316",
    "light": "#F1F2F4",
}
MIME_TYPES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".ogg": "audio/ogg",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}
_CUSTOM_AVATAR_RE = re.compile(r"^custom-avatar\.(png|jpg|jpeg|webp)$", re.IGNORECASE)
_VALID_ALLOW_SKIP_TRUE = frozenset({"1", "true", "yes", "on"})
_VALID_ALLOW_SKIP_FALSE = frozenset({"0", "false", "no", "off"})


def detect_webkit_backend() -> str:
    """Return `'gtk4'` if WebKit 6.0 typelib is available, else `'gtk3'` for WebKit2 4.1."""
    import gi

    repo = gi.Repository.get_default()
    webkit_versions = list(repo.enumerate_versions("WebKit") or ())
    if "6.0" in webkit_versions:
        return "gtk4"
    webkit2_versions = list(repo.enumerate_versions("WebKit2") or ())
    if "4.1" in webkit2_versions:
        return "gtk3"
    raise RuntimeError(
        "Neither WebKit 6.0 (GTK4) nor WebKit2 4.1 (GTK3) GI typelibs are installed."
    )


def _guess_mime_type(path: Path) -> str:
    return MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")


def _resolve_custom_avatar(config_path: Path, filename: str) -> Path | None:
    if not _CUSTOM_AVATAR_RE.match(filename):
        return None
    config_dir = config_path.resolve().parent
    for candidate in (config_dir / filename, config_dir / "assets" / filename):
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if resolved.is_relative_to(config_dir) and resolved.is_file():
            return resolved
    return None


def _decorate_avatar_url(avatar_url: str, assets_dir: Path, config_path: Path) -> str:
    """Append a short mtime cache-buster to local custom-avatar URLs."""
    if not avatar_url or "?" in avatar_url:
        return avatar_url
    parsed = urlsplit(avatar_url)
    if parsed.scheme or parsed.netloc:
        return avatar_url
    filename = Path(parsed.path).name
    if not _CUSTOM_AVATAR_RE.match(filename):
        return avatar_url

    candidates = [assets_dir / "assets" / filename]
    fallback = _resolve_custom_avatar(config_path, filename)
    if fallback is not None:
        candidates.append(fallback)

    for candidate in candidates:
        try:
            if candidate.is_file():
                stamp = int(candidate.stat().st_mtime * 1000) % 10_000_000
                return f"{avatar_url}?v={stamp}"
        except OSError:
            continue
    return avatar_url


class _GreeterStaticHandler(BaseHTTPRequestHandler):
    """Read-only loopback static handler with path traversal guards."""

    protocol_version = "HTTP/1.1"

    def __init__(
        self,
        *args: Any,
        assets_dir: Path,
        config_path: Path,
        **kwargs: Any,
    ) -> None:
        self._assets_dir = assets_dir.resolve()
        self._config_path = config_path.resolve()
        super().__init__(*args, **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A002
        LOGGER.debug("http %s - " + fmt, self.address_string(), *args)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        *,
        no_store: bool = True,
        head_only: bool = False,
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            if no_store:
                self.send_header("Cache-Control", "no-store, max-age=0")
                self.send_header("Pragma", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if not head_only and body:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_error_text(self, status: HTTPStatus, message: str, head_only: bool) -> None:
        self._send_bytes(
            int(status),
            message.encode("utf-8"),
            "text/plain; charset=utf-8",
            no_store=True,
            head_only=head_only,
        )

    def _serve(self, head_only: bool) -> None:
        raw_path = urlsplit(self.path).path
        rel_path = unquote(raw_path)
        if "\x00" in rel_path:
            self._send_error_text(HTTPStatus.BAD_REQUEST, "Bad Request", head_only)
            return

        if rel_path == "/config.json":
            try:
                if self._config_path.is_file():
                    data = self._config_path.read_bytes()
                else:
                    cfg = config_store.load_config(self._config_path)
                    data = json.dumps(cfg, indent=2, ensure_ascii=False).encode("utf-8")
            except OSError as exc:
                # 🔒 安全修复: 详细错误日志供管理员调试，但不向用户暴露路径
                LOGGER.warning("Failed to read config %s: %s", self._config_path, exc)
                self._send_error_text(
                    HTTPStatus.INTERNAL_SERVER_ERROR, "Configuration error. See system logs for details.", head_only
                )
                return
            self._send_bytes(
                HTTPStatus.OK,
                data,
                MIME_TYPES[".json"],
                no_store=True,
                head_only=head_only,
            )
            return

        normalized = rel_path.lstrip("/")
        if not normalized or normalized == "/":
            normalized = "index.html"

        # Reject explicit traversal segments before resolution.
        parts = Path(normalized).parts
        if any(part == ".." for part in parts):
            self._send_error_text(HTTPStatus.FORBIDDEN, "Forbidden", head_only)
            return

        target: Path | None = None
        try:
            candidate = (self._assets_dir / normalized).resolve()
        except OSError:
            candidate = None

        if candidate is not None:
            if not candidate.is_relative_to(self._assets_dir):
                self._send_error_text(HTTPStatus.FORBIDDEN, "Forbidden", head_only)
                return
            if candidate.is_file():
                target = candidate

        if target is None and len(parts) == 2 and parts[0] == "assets":
            target = _resolve_custom_avatar(self._config_path, parts[1])
            # 🔒 安全修复: 验证解析后的路径仍在允许的 assets 目录内
            if target is not None:
                # 额外检查: 确保解析后的路径在 assets_dir 或 config_path.parent 下
                config_parent = self._config_path.resolve().parent
                if not target.is_relative_to(config_parent):
                    self._send_error_text(HTTPStatus.FORBIDDEN, "Forbidden", head_only)
                    return

        if target is None:
            self._send_error_text(HTTPStatus.NOT_FOUND, "Not Found", head_only)
            return

        try:
            data = target.read_bytes()
        except OSError as exc:
            # 🔒 安全修复: 详细错误日志供管理员调试，但不向用户暴露路径
            LOGGER.warning("Failed to read asset %s: %s", target, exc)
            self._send_error_text(
                HTTPStatus.INTERNAL_SERVER_ERROR, "Asset read error. See system logs for details.", head_only
            )
            return

        self._send_bytes(
            HTTPStatus.OK,
            data,
            _guess_mime_type(target),
            no_store=True,
            head_only=head_only,
        )

    def do_GET(self) -> None:  # noqa: N802
        self._serve(head_only=False)

    def do_HEAD(self) -> None:  # noqa: N802
        self._serve(head_only=True)

    def do_POST(self) -> None:  # noqa: N802
        self._send_error_text(HTTPStatus.METHOD_NOT_ALLOWED, "Method Not Allowed", False)


class StaticAssetServer:
    """Loopback read-only HTTP server running on a background daemon thread."""

    def __init__(self, assets_dir: Path, config_path: Path) -> None:
        self.assets_dir = assets_dir.resolve()
        self.config_path = config_path.resolve()
        handler_cls = partial(
            _GreeterStaticHandler,
            assets_dir=self.assets_dir,
            config_path=self.config_path,
        )
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
        self._server.daemon_threads = True
        self._server.allow_reuse_address = True
        self.port: int = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="boot-ani-http",
            daemon=True,
        )
        self._closed = False

    def start(self) -> None:
        self._thread.start()
        LOGGER.info("Static server listening on http://127.0.0.1:%d", self.port)

    def stop(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            self._server.shutdown()
        except Exception:
            pass
        try:
            self._server.server_close()
        except Exception:
            pass
        if self._thread.is_alive():
            self._thread.join(timeout=1.5)


def build_start_url(port: int, args: argparse.Namespace) -> str:
    """Construct the initial loopback URL with production or preview flags."""
    params: dict[str, str] = {}
    if args.production:
        params["production"] = "1"
    else:
        params["preview"] = "1"
        params["noDrawer"] = "1"

    if args.theme:
        params["theme"] = args.theme
    if args.allow_skip is not None:
        params["allowSkip"] = "1" if args.allow_skip else "0"
    if args.pacing:
        params["pacing"] = args.pacing
    if args.exit_effect:
        params["exit"] = args.exit_effect

    query = urlencode(params)
    return f"http://127.0.0.1:{port}/index.html?{query}"


def _parse_allow_skip(value: str) -> bool:
    normalized = value.strip().lower()
    if normalized in _VALID_ALLOW_SKIP_TRUE:
        return True
    if normalized in _VALID_ALLOW_SKIP_FALSE:
        return False
    raise argparse.ArgumentTypeError(
        f"Invalid --allow-skip value {value!r}; expected 0/1/true/false."
    )


def _decode_bridge_message(raw_value: Any) -> dict[str, Any] | None:
    """Normalize a WebKit script message (GTK4 JSC.Value, GTK3 JavascriptResult, str, dict)."""
    if raw_value is None:
        return None
    if isinstance(raw_value, dict):
        return raw_value
    if isinstance(raw_value, str):
        try:
            parsed = json.loads(raw_value)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None

    jsc_value = raw_value.get_js_value() if hasattr(raw_value, "get_js_value") else raw_value
    if jsc_value is None:
        return None

    try:
        if hasattr(jsc_value, "is_string") and jsc_value.is_string():
            raw_json = jsc_value.to_string()
        elif hasattr(jsc_value, "to_json"):
            raw_json = jsc_value.to_json(0)
        else:
            raw_json = str(jsc_value)
        if not raw_json:
            return None
        parsed = json.loads(raw_json)
        return parsed if isinstance(parsed, dict) else None
    except Exception as exc:
        LOGGER.warning("Failed to decode bridge message: %s", exc)
        return None


def _encode_js_receive_script(message: dict[str, Any]) -> str:
    payload = json.dumps(message, ensure_ascii=False)
    payload = payload.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    return (
        "if (typeof window.__GREETER_BRIDGE_RECEIVE__ === 'function') "
        f"{{ window.__GREETER_BRIDGE_RECEIVE__({payload}); }}"
    )


def _mock_authenticate(password: str) -> tuple[bool, str]:
    normalized = password.strip().lower()
    if not normalized:
        return False, "CREDENTIALS REQUIRED"
    if normalized in ("wrong", "fail"):
        return False, "INVALID CREDENTIALS"
    return True, "ACCESS GRANTED"


class GreeterBridgeController:
    """Backend-agnostic handler for the 5 `src/js/bridge.js` message types."""

    def __init__(
        self,
        *,
        production: bool,
        config_path: Path,
        assets_dir: Path,
        send_js: Callable[[dict[str, Any]], None],
        schedule_quit: Callable[[int], None],
        greetd: greetd_client.GreetdClient | None = None,
    ) -> None:
        self.production = production
        self.config_path = config_path.resolve()
        self.assets_dir = assets_dir.resolve()
        self._send_js = send_js
        self._schedule_quit = schedule_quit
        self._greetd = greetd if greetd is not None else greetd_client.GreetdClient()
        self._stop_event = threading.Event()

    def stop(self) -> None:
        self._stop_event.set()
        self._greetd.close()

    def _spawn(self, name: str, fn: Callable[[], None]) -> None:
        threading.Thread(target=fn, name=name, daemon=True).start()

    def handle_raw_message(self, raw_value: Any) -> None:
        msg = _decode_bridge_message(raw_value)
        if not msg:
            LOGGER.warning("Ignoring malformed JS bridge message")
            return
        self.handle_message(msg)

    def handle_message(self, msg: dict[str, Any]) -> None:
        msg_type = str(msg.get("type") or "").strip()
        if msg_type == "ready":
            LOGGER.info("Greeter frontend ready (ts=%s)", msg.get("ts"))
            return
        if msg_type == "get-display-data":
            self._handle_get_display_data()
            return
        if msg_type == "authenticate":
            username = str(msg.get("username") or "")
            password = str(msg.get("password") or "")
            self._handle_authenticate(username, password)
            return
        if msg_type == "start-session":
            session = str(msg.get("session") or "").strip()
            self._handle_start_session(session)
            return
        if msg_type == "power":
            action = str(msg.get("action") or "").strip()
            self._handle_power(action)
            return
        LOGGER.warning("Ignoring unknown bridge message type: %r", msg_type)

    def _handle_get_display_data(self) -> None:
        def worker() -> None:
            cfg = config_store.load_config(self.config_path)
            try:
                payload = config_store.build_display_data_payload(cfg, live_probe=True)
            except Exception as exc:
                LOGGER.warning("Live probe failed during get-display-data: %s", exc)
                payload = config_store.build_display_data_payload(cfg, live_probe=False)
            avatar = payload.get("avatar")
            if isinstance(avatar, str):
                payload["avatar"] = _decorate_avatar_url(
                    avatar, self.assets_dir, self.config_path
                )
            if not self._stop_event.is_set():
                self._send_js({**payload, "type": "display-data"})

        self._spawn("boot-ani-display-data", worker)

    def _handle_authenticate(self, username: str, password: str) -> None:
        def worker() -> None:
            if self.production:
                ok, message = self._greetd.authenticate_password(username, password)
            else:
                ok, message = _mock_authenticate(password)
            LOGGER.info(
                "Authentication %s (mode=%s)",
                "succeeded" if ok else "failed",
                "production" if self.production else "preview",
            )
            if not self._stop_event.is_set():
                self._send_js({"type": "auth_result", "ok": bool(ok), "message": message})

        self._spawn("boot-ani-auth", worker)

    def _handle_start_session(self, requested_session: str) -> None:
        def worker() -> None:
            cfg = config_store.load_config(self.config_path)
            session = requested_session or str(cfg.get("session") or "ubuntu").strip() or "ubuntu"

            if not self.production:
                LOGGER.info("Preview start-session accepted for %r", session)
                if not self._stop_event.is_set():
                    self._send_js({"type": "session-started", "session": session})
                    self._schedule_quit(650)
                return

            try:
                cmd, env = greetd_client.resolve_session_command(session)
                LOGGER.info("Starting session %r via cmd=%s", session, cmd)
                resp = self._greetd.start_session(cmd, env)
                if resp.get("type") == "success":
                    if not self._stop_event.is_set():
                        self._send_js({"type": "session-started", "session": session})
                        self._schedule_quit(120)
                    return
                err_msg = (
                    str(resp.get("description") or "").strip()
                    or str(resp.get("error_type") or "").strip()
                    or "SESSION_START_FAILED"
                )
            except Exception as exc:
                err_msg = str(exc) or "SESSION_START_FAILED"

            LOGGER.error("Failed to start session %r: %s", session, err_msg)
            if not self._stop_event.is_set():
                self._send_js({"type": "session-error", "message": err_msg})

        self._spawn("boot-ani-start-session", worker)

    def _handle_power(self, action: str) -> None:
        if action not in ("reboot", "shutdown"):
            LOGGER.warning("Ignoring invalid power action: %r", action)
            return

        if not self.production:
            LOGGER.info("Preview power action %r requested; closing preview.", action)
            self._schedule_quit(50)
            return

        systemctl_cmd = "reboot" if action == "reboot" else "poweroff"
        LOGGER.info("Executing system power action: systemctl %s", systemctl_cmd)
        try:
            subprocess.Popen(
                ["systemctl", systemctl_cmd],
                start_new_session=True,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError as exc:
            LOGGER.error("Failed to run systemctl %s: %s", systemctl_cmd, exc)


def _configure_webkit_settings(
    webkit_mod: Any,
    webview: Any,
    *,
    production: bool,
    theme_hex: str,
    gdk_mod: Any,
) -> None:
    settings = webview.get_settings()
    if hasattr(settings, "set_media_playback_requires_user_gesture"):
        settings.set_media_playback_requires_user_gesture(False)
    if hasattr(settings, "set_enable_developer_extras"):
        settings.set_enable_developer_extras(not production)
    if hasattr(settings, "set_enable_write_console_messages_to_stdout"):
        settings.set_enable_write_console_messages_to_stdout(not production)
    if hasattr(settings, "set_enable_webgl"):
        settings.set_enable_webgl(True)

    # Set initial background color before navigation to avoid white-flash frames.
    rgba = gdk_mod.RGBA()
    if rgba.parse(theme_hex):
        webview.set_background_color(rgba)

    if production:
        webview.connect("context-menu", lambda *_args: True)

    try:
        context = webkit_mod.WebContext.get_default()
        if context is not None and hasattr(context, "set_cache_model"):
            context.set_cache_model(webkit_mod.CacheModel.DOCUMENT_VIEWER)
    except Exception:
        pass


def _create_webview(webkit_mod: Any, ucm: Any) -> Any:
    kwargs: dict[str, Any] = {"user_content_manager": ucm}
    if hasattr(webkit_mod, "WebsitePolicies") and hasattr(webkit_mod, "AutoplayPolicy"):
        kwargs["website_policies"] = webkit_mod.WebsitePolicies(
            autoplay=webkit_mod.AutoplayPolicy.ALLOW
        )
    return webkit_mod.WebView(**kwargs)


def _register_greeter_handler(ucm: Any, callback: Callable[[Any], None]) -> None:
    try:
        ucm.register_script_message_handler("greeter")
    except TypeError:
        ucm.register_script_message_handler("greeter", None)
    ucm.connect("script-message-received::greeter", lambda _ucm, msg: callback(msg))


def _evaluate_js(webview: Any, script: str) -> None:
    if hasattr(webview, "evaluate_javascript"):
        webview.evaluate_javascript(script, -1, None, None, None, None)
    else:
        webview.run_javascript(script, None, None, None)


def _install_unix_signal_handlers(glib_mod: Any, on_signal: Callable[[], None]) -> list[int]:
    sources: list[int] = []
    add_fn = None
    try:
        from gi.repository import GLibUnix  # type: ignore[attr-defined]

        if hasattr(GLibUnix, "signal_add"):
            add_fn = GLibUnix.signal_add
    except Exception:
        add_fn = None

    if add_fn is None and hasattr(glib_mod, "unix_signal_add"):
        add_fn = glib_mod.unix_signal_add

    def _handler(*_args: Any) -> bool:
        on_signal()
        return False

    if add_fn is not None:
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                sources.append(int(add_fn(glib_mod.PRIORITY_DEFAULT, sig, _handler)))
            except Exception:
                pass
    else:
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_a: glib_mod.idle_add(_handler))
    return sources


def _run_gtk4(
    args: argparse.Namespace,
    server: StaticAssetServer,
    start_url: str,
    theme_hex: str,
) -> int:
    import gi

    gi.require_version("Gtk", "4.0")
    gi.require_version("Gdk", "4.0")
    gi.require_version("WebKit", "6.0")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit  # type: ignore[attr-defined]

    app = Gtk.Application(
        application_id="org.boot_ani.greeter",
        flags=Gio.ApplicationFlags.NON_UNIQUE,
    )
    shutting_down = {"value": False}
    window_ref: dict[str, Any] = {"win": None}
    controller_ref: dict[str, GreeterBridgeController | None] = {"ctrl": None}
    quit_timer_ref: dict[str, int | None] = {"id": None}
    signal_sources: list[int] = []

    def do_shutdown(*, close_window: bool = True) -> None:
        if shutting_down["value"]:
            return
        shutting_down["value"] = True
        if quit_timer_ref["id"] is not None:
            try:
                GLib.source_remove(quit_timer_ref["id"])
            except Exception:
                pass
            quit_timer_ref["id"] = None
        for src_id in signal_sources:
            try:
                GLib.source_remove(src_id)
            except Exception:
                pass
        signal_sources.clear()
        ctrl = controller_ref["ctrl"]
        if ctrl is not None:
            ctrl.stop()
        server.stop()
        win = window_ref["win"]
        if close_window and win is not None:
            try:
                win.close()
            except Exception:
                pass
        app.quit()

    def schedule_quit(delay_ms: int) -> None:
        def _arm() -> bool:
            if quit_timer_ref["id"] is not None or shutting_down["value"]:
                return False

            def _fire() -> bool:
                quit_timer_ref["id"] = None
                do_shutdown()
                return False

            if delay_ms <= 0:
                do_shutdown()
            else:
                quit_timer_ref["id"] = int(GLib.timeout_add(delay_ms, _fire))
            return False

        GLib.idle_add(_arm)

    def on_activate(application: Any) -> None:
        display = Gdk.Display.get_default()
        if display is not None:
            css = Gtk.CssProvider()
            css.load_from_data(f"window {{ background-color: {theme_hex}; }}".encode("utf-8"))
            Gtk.StyleContext.add_provider_for_display(
                display, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            )

        ucm = WebKit.UserContentManager()
        webview = _create_webview(WebKit, ucm)
        _configure_webkit_settings(
            WebKit,
            webview,
            production=args.production,
            theme_hex=theme_hex,
            gdk_mod=Gdk,
        )

        def send_js(payload: dict[str, Any]) -> None:
            script = _encode_js_receive_script(payload)

            def _run() -> bool:
                if not shutting_down["value"]:
                    _evaluate_js(webview, script)
                return False

            GLib.idle_add(_run)

        controller = GreeterBridgeController(
            production=args.production,
            config_path=args.config,
            assets_dir=args.assets_dir,
            send_js=send_js,
            schedule_quit=schedule_quit,
        )
        controller_ref["ctrl"] = controller
        _register_greeter_handler(ucm, controller.handle_raw_message)

        window = Gtk.ApplicationWindow(application=application)
        window_ref["win"] = window
        is_fullscreen = bool(args.production or args.fullscreen)

        if args.production:
            window.set_decorated(False)
            window.fullscreen()
        else:
            window.set_title(PREVIEW_WINDOW_TITLE)
            window.set_default_size(args.width, args.height)
            if args.fullscreen:
                window.fullscreen()

        if not args.production:
            state = {"fullscreen": is_fullscreen}
            key_ctrl = Gtk.EventControllerKey()

            def on_key_pressed(_ctrl: Any, keyval: int, _keycode: int, mods: Any) -> bool:
                if keyval == Gdk.KEY_F11:
                    if state["fullscreen"]:
                        window.unfullscreen()
                        state["fullscreen"] = False
                    else:
                        window.fullscreen()
                        state["fullscreen"] = True
                    return True
                if keyval == Gdk.KEY_F4 and bool(mods & Gdk.ModifierType.ALT_MASK):
                    do_shutdown()
                    return True
                return False

            key_ctrl.connect("key-pressed", on_key_pressed)
            window.add_controller(key_ctrl)

        window.connect(
            "close-request",
            lambda *_args: (do_shutdown(close_window=False), False)[1],
        )
        window.set_child(webview)
        webview.load_uri(start_url)
        window.present()

    signal_sources.extend(_install_unix_signal_handlers(GLib, do_shutdown))
    app.connect("activate", on_activate)
    try:
        return int(app.run([]))
    finally:
        do_shutdown()


def _run_gtk3(
    args: argparse.Namespace,
    server: StaticAssetServer,
    start_url: str,
    theme_hex: str,
) -> int:
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gdk, GLib, Gtk, WebKit2  # type: ignore[attr-defined]

    shutting_down = {"value": False}
    window_ref: dict[str, Any] = {"win": None}
    controller_ref: dict[str, GreeterBridgeController | None] = {"ctrl": None}
    quit_timer_ref: dict[str, int | None] = {"id": None}
    signal_sources: list[int] = []

    def do_shutdown(*, close_window: bool = True) -> None:
        if shutting_down["value"]:
            return
        shutting_down["value"] = True
        if quit_timer_ref["id"] is not None:
            try:
                GLib.source_remove(quit_timer_ref["id"])
            except Exception:
                pass
            quit_timer_ref["id"] = None
        for src_id in signal_sources:
            try:
                GLib.source_remove(src_id)
            except Exception:
                pass
        signal_sources.clear()
        ctrl = controller_ref["ctrl"]
        if ctrl is not None:
            ctrl.stop()
        server.stop()
        win = window_ref["win"]
        if close_window and win is not None:
            try:
                win.destroy()
            except Exception:
                pass
        if Gtk.main_level() > 0:
            Gtk.main_quit()

    def schedule_quit(delay_ms: int) -> None:
        def _arm() -> bool:
            if quit_timer_ref["id"] is not None or shutting_down["value"]:
                return False

            def _fire() -> bool:
                quit_timer_ref["id"] = None
                do_shutdown()
                return False

            if delay_ms <= 0:
                do_shutdown()
            else:
                quit_timer_ref["id"] = int(GLib.timeout_add(delay_ms, _fire))
            return False

        GLib.idle_add(_arm)

    screen = Gdk.Screen.get_default()
    if screen is not None:
        css = Gtk.CssProvider()
        css.load_from_data(f"window {{ background-color: {theme_hex}; }}".encode("utf-8"))
        Gtk.StyleContext.add_provider_for_screen(
            screen, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )

    ucm = WebKit2.UserContentManager()
    webview = _create_webview(WebKit2, ucm)
    _configure_webkit_settings(
        WebKit2,
        webview,
        production=args.production,
        theme_hex=theme_hex,
        gdk_mod=Gdk,
    )

    def send_js(payload: dict[str, Any]) -> None:
        script = _encode_js_receive_script(payload)

        def _run() -> bool:
            if not shutting_down["value"]:
                _evaluate_js(webview, script)
            return False

        GLib.idle_add(_run)

    controller = GreeterBridgeController(
        production=args.production,
        config_path=args.config,
        assets_dir=args.assets_dir,
        send_js=send_js,
        schedule_quit=schedule_quit,
    )
    controller_ref["ctrl"] = controller
    _register_greeter_handler(ucm, controller.handle_raw_message)

    window = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    window_ref["win"] = window
    is_fullscreen = bool(args.production or args.fullscreen)

    if args.production:
        window.set_decorated(False)
        window.fullscreen()
    else:
        window.set_title(PREVIEW_WINDOW_TITLE)
        window.set_default_size(args.width, args.height)
        window.set_position(Gtk.WindowPosition.CENTER)
        if args.fullscreen:
            window.fullscreen()

    if not args.production:
        state = {"fullscreen": is_fullscreen}

        def on_key_press(_win: Any, event: Any) -> bool:
            if event.keyval == Gdk.KEY_F11:
                if state["fullscreen"]:
                    window.unfullscreen()
                    state["fullscreen"] = False
                else:
                    window.fullscreen()
                    state["fullscreen"] = True
                return True
            if event.keyval == Gdk.KEY_F4 and bool(event.state & Gdk.ModifierType.MOD1_MASK):
                do_shutdown()
                return True
            return False

        window.connect("key-press-event", on_key_press)

    window.connect("destroy", lambda *_args: do_shutdown(close_window=False))
    window.add(webview)
    signal_sources.extend(_install_unix_signal_handlers(GLib, do_shutdown))
    webview.load_uri(start_url)
    window.show_all()

    try:
        Gtk.main()
        return 0
    finally:
        do_shutdown()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Native WebKitGTK + greetd IPC host for Ubuntu boot-ani."
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--production",
        action="store_true",
        help="Run fullscreen against real greetd IPC and system power actions.",
    )
    mode_group.add_argument(
        "--preview",
        action="store_true",
        help="Run windowed preview with mock authentication (default).",
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=None,
        help="Path to config.json (defaults to /etc/boot-ani/config.json in production when present, else project config.json).",
    )
    parser.add_argument(
        "--assets-dir",
        type=Path,
        default=config_store.PROJECT_ROOT,
        help="Directory containing index.html, src/, and assets/.",
    )
    parser.add_argument(
        "--fullscreen",
        action="store_true",
        help="Start preview window in fullscreen mode.",
    )
    parser.add_argument(
        "--width",
        type=int,
        default=1280,
        help="Initial preview window width (default: 1280).",
    )
    parser.add_argument(
        "--height",
        type=int,
        default=720,
        help="Initial preview window height (default: 720).",
    )
    parser.add_argument(
        "--theme",
        choices=("dark", "light"),
        default=None,
        help="Override UI theme via URL query parameter.",
    )
    parser.add_argument(
        "--allow-skip",
        nargs="?",
        const=True,
        default=None,
        type=_parse_allow_skip,
        metavar="0|1",
        help="Override allowSkip via URL query parameter.",
    )
    parser.add_argument(
        "--pacing",
        choices=("full", "fast"),
        default=None,
        help="Override pacing via URL query parameter.",
    )
    parser.add_argument(
        "--exit",
        dest="exit_effect",
        choices=("shutter", "fade", "mosaic"),
        default=None,
        help="Override exitEffect via URL query parameter.",
    )
    parser.add_argument(
        "--log-level",
        default="INFO",
        choices=("DEBUG", "INFO", "WARNING", "ERROR"),
        help="Logging verbosity (default: INFO).",
    )
    args = parser.parse_args(argv)
    if not args.production:
        args.preview = True
    if args.config is None:
        if args.production and config_store.SYSTEM_CONFIG_PATH.is_file():
            args.config = config_store.SYSTEM_CONFIG_PATH
        else:
            args.config = config_store.PROJECT_CONFIG_PATH
    args.config = Path(args.config).resolve()
    args.assets_dir = Path(args.assets_dir).resolve()
    return args


def _resolve_initial_theme(args: argparse.Namespace) -> str:
    if args.theme in THEME_BG_COLORS:
        return args.theme
    cfg = config_store.load_config(args.config)
    theme = str(cfg.get("theme") or "dark")
    return theme if theme in THEME_BG_COLORS else "dark"


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=getattr(logging, args.log_level),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    if not (args.assets_dir / "index.html").is_file():
        LOGGER.error("Assets directory missing index.html: %s", args.assets_dir)
        return 1

    theme = _resolve_initial_theme(args)
    theme_hex = THEME_BG_COLORS[theme]
    backend = detect_webkit_backend()
    LOGGER.info(
        "Starting boot_ani_host (mode=%s, backend=%s, theme=%s, config=%s)",
        "production" if args.production else "preview",
        backend,
        theme,
        args.config,
    )

    server = StaticAssetServer(args.assets_dir, args.config)
    server.start()
    start_url = build_start_url(server.port, args)

    try:
        if backend == "gtk4":
            return _run_gtk4(args, server, start_url, theme_hex)
        return _run_gtk3(args, server, start_url, theme_hex)
    finally:
        server.stop()


if __name__ == "__main__":
    raise SystemExit(main())
