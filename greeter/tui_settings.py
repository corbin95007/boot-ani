#!/usr/bin/env python3
"""btop-inspired pure-stdlib Terminal User Interface for Ubuntu Boot Animation (boot-ani)."""

from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Callable

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from greeter import config_store, system_probe, tui_image  # noqa: E402
from greeter.tui_render import (  # noqa: E402
    InputEvent,
    Palette,
    ScreenBuffer,
    Style,
    Terminal,
    detect_cell_aspect,
    detect_color_mode,
    display_width,
    sanitize_line,
    strip_ansi,
    truncate_to_width,
    wrap_to_width,
)

APP_VERSION = "v3.3.2"
HOST_SCRIPT_PATH = PROJECT_ROOT / "greeter" / "boot_ani_host.py"
INSTALL_COMMAND = "sudo ./scripts/install-greeter.sh"
PICKER_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".svg"}

MIN_COLS_WARN = 72
MIN_ROWS_WARN = 20
ACTIVE_TOGGLE_OFF = Style(fg=Palette.TEXT_SECONDARY, bg=Palette.ACTIVE_BG)

# ── Option Catalogs (Value, EN Label, CN Label) ─────────────────────────────

THEME_OPTIONS: list[tuple[str, str, str]] = [
    ("dark", "DARK", "深色主题"),
    ("light", "LIGHT", "浅色主题"),
]

FILTER_OPTIONS: list[tuple[str, str, str]] = [
    ("duotone-cyan", "DUOTONE CYAN", "青蓝双色调"),
    ("clean-hud", "CLEAN HUD", "原色清晰"),
    ("mono-blueprint", "MONO BLUEPRINT", "单色蓝图"),
    ("amber-terminal", "AMBER TERMINAL", "琥珀终端"),
]

PACING_OPTIONS: list[tuple[str, str, str]] = [
    ("full", "FULL (9.8s)", "完整节奏"),
    ("fast", "FAST (5.2s)", "快速节奏"),
]

EXIT_OPTIONS: list[tuple[str, str, str]] = [
    ("mosaic", "MOSAIC", "马赛克溶解"),
    ("shutter", "SHUTTER", "快门扫描"),
    ("fade", "FADE", "平滑淡出"),
]


@dataclass(frozen=True, slots=True)
class SectionDef:
    """Left navigation rail section definition."""

    number: int
    key: str
    title_en: str
    title_cn: str


SECTIONS: list[SectionDef] = [
    SectionDef(1, "boot", "Boot & System", "开机与系统状态"),
    SectionDef(2, "appearance", "Appearance & Avatar", "外观与头像"),
    SectionDef(3, "playback", "Playback & Skip", "播放与跳过控制"),
    SectionDef(4, "operator", "Operator & User", "用户与操作员"),
    SectionDef(5, "hardware", "Hardware Telemetry", "本机硬件参数"),
]


@dataclass(slots=True)
class SettingItem:
    """One vertical bilingual row inside the right settings panel."""

    key: str
    label_en: str
    label_cn: str
    val_en: str
    val_cn: str
    kind: str  # "toggle", "cycle", "action", "input", "picker", "readonly"
    hint_en: str
    hint_cn: str
    val_style: Style = Palette.PANEL
    val_focus_style: Style = Palette.ACTIVE_BOLD
    on_cycle: Callable[[int], None] | None = None
    on_activate: Callable[[], None] | None = None


@dataclass(slots=True)
class HitRect:
    """Mouse hit-testing rectangle."""

    x: int
    y: int
    w: int
    h: int
    action: str
    payload: Any = None

    def contains(self, px: int, py: int) -> bool:
        return self.x <= px < self.x + self.w and self.y <= py < self.y + self.h


# ── Modals ──────────────────────────────────────────────────────────────────


@dataclass(slots=True)
class TextModal:
    """Vertical bilingual single-line text input dialog."""

    title_en: str
    title_cn: str
    hint_en: str
    hint_cn: str
    value: str
    cursor: int
    on_submit: Callable[[str], None]
    allow_empty: bool = False
    kind: str = field(init=False, default="text")

    def move_cursor(self, pos: int) -> None:
        self.cursor = max(0, min(len(self.value), pos))

    def insert(self, ch: str) -> None:
        clean = sanitize_line(ch)
        if not clean:
            return
        self.value = self.value[: self.cursor] + clean + self.value[self.cursor :]
        self.cursor += len(clean)

    def backspace(self) -> None:
        if self.cursor > 0:
            self.value = self.value[: self.cursor - 1] + self.value[self.cursor :]
            self.cursor -= 1

    def delete(self) -> None:
        if self.cursor < len(self.value):
            self.value = self.value[: self.cursor] + self.value[self.cursor + 1 :]

    def delete_word(self) -> None:
        if self.cursor == 0:
            return
        left = self.value[: self.cursor]
        stripped = left.rstrip()
        idx = stripped.rfind(" ")
        new_pos = 0 if idx < 0 else idx + 1
        self.value = self.value[:new_pos] + self.value[self.cursor :]
        self.cursor = new_pos


@dataclass(slots=True)
class NoticeButton:
    key: str
    label_en: str
    label_cn: str
    primary: bool = False
    callback: Callable[[], None] | None = None


@dataclass(slots=True)
class NoticeModal:
    """Vertical bilingual confirmation, error, or command-instruction dialog."""

    title_en: str
    title_cn: str
    body_en: str
    body_cn: str
    buttons: list[NoticeButton]
    command: str = ""
    tone: str = "accent"  # "accent", "red", "blue", "green"
    selected: int = 0
    kind: str = field(init=False, default="notice")


@dataclass(slots=True)
class FileEntry:
    name: str
    path: Path
    is_dir: bool
    is_parent: bool = False
    supported: bool = True
    size_bytes: int = 0


@dataclass(slots=True)
class FilePickerModal:
    """Interactive TUI file browser for avatar selection."""

    current_dir: Path
    entries: list[FileEntry] = field(default_factory=list)
    selected: int = 0
    scroll: int = 0
    show_hidden: bool = False
    path_mode: bool = False
    path_input: str = ""
    path_cursor: int = 0
    error_en: str = ""
    error_cn: str = ""
    kind: str = field(init=False, default="files")

    def reload(self) -> None:
        self.error_en = ""
        self.error_cn = ""
        target = self.current_dir
        try:
            resolved = target.expanduser().resolve()
        except OSError:
            resolved = Path.home()
        if not resolved.is_dir():
            resolved = Path.home()
        self.current_dir = resolved

        dirs: list[FileEntry] = []
        files: list[FileEntry] = []
        try:
            with os.scandir(resolved) as it:
                for entry in it:
                    name = entry.name
                    if not self.show_hidden and name.startswith("."):
                        continue
                    try:
                        is_dir = entry.is_dir(follow_symlinks=True)
                    except OSError:
                        continue
                    full = Path(entry.path)
                    if is_dir:
                        dirs.append(FileEntry(name=name, path=full, is_dir=True))
                    else:
                        ext = full.suffix.lower()
                        if ext in PICKER_EXTS:
                            try:
                                size = entry.stat(follow_symlinks=True).st_size
                            except OSError:
                                size = 0
                            files.append(
                                FileEntry(
                                    name=name,
                                    path=full,
                                    is_dir=False,
                                    supported=(ext in config_store.VALID_AVATAR_EXTS),
                                    size_bytes=size,
                                )
                            )
        except OSError as exc:
            self.error_en = f"Cannot read directory: {exc}"
            self.error_cn = "无法读取该目录，请检查权限"

        dirs.sort(key=lambda e: e.name.lower())
        files.sort(key=lambda e: e.name.lower())

        items: list[FileEntry] = []
        if resolved.parent != resolved:
            items.append(
                FileEntry(
                    name="..",
                    path=resolved.parent,
                    is_dir=True,
                    is_parent=True,
                )
            )
        items.extend(dirs)
        items.extend(files)
        self.entries = items
        self.selected = max(0, min(self.selected, max(0, len(items) - 1)))
        self.scroll = max(0, min(self.scroll, max(0, len(items) - 1)))


@dataclass(slots=True)
class ZoomPreviewModal:
    """High-resolution centered modal previewing the avatar in 2x2 quadrant blocks."""

    kind: str = field(init=False, default="zoom")


# ── Formatting Helpers ──────────────────────────────────────────────────────


def _join_nonempty(parts: list[str], sep: str = " · ") -> str:
    cleaned = [p.strip() for p in parts if isinstance(p, str) and p.strip()]
    return sep.join(cleaned) if cleaned else "—"


def _option_meta(options: list[tuple[str, str, str]], value: str) -> tuple[str, str]:
    for key, en, cn in options:
        if key == value:
            return en, cn
    return options[0][1], options[0][2]


def _cycle_option(options: list[tuple[str, str, str]], current: str, delta: int) -> str:
    keys = [k for k, _, _ in options]
    idx = keys.index(current) if current in keys else 0
    return keys[(idx + delta) % len(keys)]


def _fit_square_cells(
    max_cols: int,
    max_rows: int,
    cell_aspect: float,
    min_rows: int = 4,
) -> tuple[int, int]:
    """Fit a physical 1:1 square inside (max_cols, max_rows) for the given cell height/width ratio."""
    aspect = max(1.2, min(3.5, float(cell_aspect)))
    if max_cols < 4 or max_rows < 2:
        return max(2, max_cols), max(1, max_rows)
    max_rows_from_w = int(math.floor(max_cols / aspect))
    inner_rows = max(min(min_rows, max_rows), min(max_rows, max_rows_from_w))
    inner_cols = int(round(inner_rows * aspect))
    if inner_cols > max_cols:
        inner_cols = max_cols
        inner_rows = max(1, int(round(inner_cols / aspect)))
    return max(2, inner_cols), max(1, inner_rows)


def _format_size(num: int) -> str:
    if num >= 1024 * 1024:
        return f"{num / (1024 * 1024):.1f}M"
    if num >= 1024:
        return f"{max(1, num // 1024)}K"
    return f"{num}B"


def _format_size_kb(num: int) -> str:
    if num >= 1024 * 1024:
        return f"{num / (1024 * 1024):.1f} MB"
    if num >= 1024:
        return f"{max(1, num // 1024)} KB"
    return f"{num} B"


def _format_avatar_name(raw_path: str) -> tuple[str, str]:
    text = (raw_path or "").strip()
    if not text:
        return "(empty)", "未设置"
    return Path(text).name, "已设置"


def _format_dm_status(status: dict[str, Any]) -> tuple[str, str, str]:
    """Return (short_pill, value_en, value_cn)."""
    installed = bool(status.get("isInstalled"))
    greetd = bool(status.get("greetdEnabled"))
    active_dm = str(status.get("activeDm") or "none")
    gdm_unit = str(status.get("gdmUnit") or "gdm.service")

    if greetd:
        unit_label = "greetd.service"
        if installed:
            return "DM: GREETD", f"{unit_label} · installed", "已部署 · 开机动画已启用"
        return "DM: GREETD", f"{unit_label} · partial", "已启用但缺少控制脚本"
    if active_dm.startswith("gdm") or status.get("gdmEnabled"):
        if installed:
            return "DM: GDM", f"{gdm_unit} · installed", "已部署 · 当前使用默认登录"
        return "DM: GDM", f"{gdm_unit} · not installed", "未部署 · 当前使用默认登录"
    if installed:
        return f"DM: {active_dm.upper()}", f"{active_dm} · installed", "已部署到系统"
    return f"DM: {active_dm.upper()}", f"{active_dm} · not installed", "未部署到系统"


def _format_config_display(path: Path) -> str:
    try:
        rel = path.resolve().relative_to(PROJECT_ROOT.resolve())
        return f"./{rel.as_posix()}"
    except ValueError:
        return str(path)


# ── Main TUI Application ────────────────────────────────────────────────────


class BootAniTuiApp:
    """State controller, renderer, and event loop for boot-ani TUI."""

    def __init__(
        self,
        config_path: Path | None = None,
        *,
        initial_section: int = 1,
        eager_probe: bool = True,
    ) -> None:
        self.config_path = (
            Path(config_path).resolve()
            if config_path is not None
            else config_store.PROJECT_CONFIG_PATH
        )
        self.project_dir = (
            PROJECT_ROOT
            if self.config_path == config_store.PROJECT_CONFIG_PATH.resolve()
            else self.config_path.parent
        )
        self.config: dict[str, Any] = config_store.load_config(self.config_path)
        self.dirty = False
        self.avatar_preview_raw = False
        self.cell_aspect: float = detect_cell_aspect()
        self.section_idx = max(0, min(len(SECTIONS) - 1, initial_section - 1))
        self.focus_pane = "content"  # "nav" or "content"
        self.row_cursor: list[int] = [0] * len(SECTIONS)
        self.row_scroll: list[int] = [0] * len(SECTIONS)

        self.system_status: dict[str, Any] = {}
        self.users: list[dict[str, Any]] = []
        self.modal: TextModal | NoticeModal | FilePickerModal | ZoomPreviewModal | None = None

        self.toast_msg = ""
        self.toast_tone = "info"  # "info", "green", "accent", "red"
        self.toast_until = 0.0
        self._event_queue: queue.SimpleQueue[tuple[str, Any]] = queue.SimpleQueue()
        self._preview_proc: subprocess.Popen[str] | None = None
        self._hit_rects: list[HitRect] = []
        self._terminal: Terminal | None = None
        self._should_quit = False
        self._last_viewport_rows = 4
        self._nav_rect: tuple[int, int, int, int] = (0, 0, 0, 0)
        self._content_rect: tuple[int, int, int, int] = (0, 0, 0, 0)
        self._modal_list_rect: tuple[int, int, int, int] = (0, 0, 0, 0)
        self._modal_visible_rows = 10

        if eager_probe:
            self.refresh_deployment_status(silent=True)
            self.scan_users(apply_to_cfg=False, silent=True)

    # ── Status & Toast Helpers ──────────────────────────────────────────────

    def set_toast(self, message: str, tone: str = "info", duration: float = 4.2) -> None:
        self.toast_msg = sanitize_line(message)
        self.toast_tone = tone
        self.toast_until = time.monotonic() + duration

    def _drain_async_events(self) -> bool:
        changed = False
        while True:
            try:
                kind, payload = self._event_queue.get_nowait()
            except queue.Empty:
                break
            changed = True
            if kind == "toast":
                msg, tone = payload
                self.set_toast(msg, tone=tone)
            elif kind == "preview_exit":
                proc, rc, stderr_tail = payload
                if self._preview_proc is proc:
                    self._preview_proc = None
                if rc == 0:
                    self.set_toast("Preview closed · 预览已关闭", tone="info")
                else:
                    detail = stderr_tail.splitlines()[-1] if stderr_tail else f"exit {rc}"
                    self.set_toast(f"Preview error ({rc}): {detail}", tone="red", duration=6.5)
        return changed

    # ── Data Operations ─────────────────────────────────────────────────────

    def save_config(self, silent: bool = False) -> bool:
        try:
            config_store.save_config(self.config, self.config_path)
            self.config = config_store.load_config(self.config_path)
            self.dirty = False
            if not silent:
                self.set_toast(
                    f"Saved to {_format_config_display(self.config_path)} · 配置已保存",
                    tone="green",
                )
            return True
        except Exception as exc:  # noqa: BLE001
            self.modal = NoticeModal(
                title_en="Save Failed",
                title_cn="保存配置失败",
                body_en=f"Could not write {self.config_path}: {exc}",
                body_cn="请检查目标文件权限与磁盘空间",
                buttons=[NoticeButton("ok", "Close", "关闭", primary=True)],
                tone="red",
            )
            return False

    def refresh_deployment_status(self, silent: bool = False) -> None:
        try:
            self.system_status = config_store.get_system_deployment_status()
            if not silent:
                _, val_en, val_cn = _format_dm_status(self.system_status)
                self.set_toast(f"Status: {val_en} · {val_cn}", tone="green")
        except Exception as exc:  # noqa: BLE001
            if not silent:
                self.set_toast(f"Status probe failed: {exc}", tone="red")

    def scan_users(self, apply_to_cfg: bool = True, silent: bool = False) -> None:
        try:
            users = system_probe.probe_users()
        except Exception as exc:  # noqa: BLE001
            if not silent:
                self.set_toast(f"User scan failed: {exc}", tone="red")
            return

        self.users = users
        if not users:
            if not silent:
                self.set_toast("No interactive local users found · 未检测到本地用户", tone="accent")
            return

        if apply_to_cfg:
            configured = str(self.config["operator"].get("loginName") or "").strip()
            target = None
            if configured:
                for u in users:
                    if u.get("loginName") == configured:
                        target = u
                        break
            if target is None:
                target = system_probe.probe_current_or_primary_user(users)
            if target is not None:
                self.config = config_store.apply_user_to_config(self.config, target)
                self.dirty = True
                if not silent:
                    login = self.config["operator"].get("loginName") or ""
                    self.set_toast(
                        f"Loaded {len(users)} user(s), active: {login} · 已读取用户，按 s 保存",
                        tone="green",
                    )

    def scan_hardware(self) -> None:
        try:
            probe = system_probe.probe_system()
        except Exception as exc:  # noqa: BLE001
            self.set_toast(f"Hardware probe failed: {exc}", tone="red")
            return
        self.config = config_store.apply_system_probe_to_config(self.config, probe)
        self.dirty = True
        self.set_toast(
            "Hardware telemetry updated (press s to save) · 硬件参数已刷新，按 s 保存",
            tone="green",
        )

    def _current_user_index(self) -> int:
        if not self.users:
            return -1
        configured = str(self.config["operator"].get("loginName") or "").strip()
        for idx, u in enumerate(self.users):
            if str(u.get("loginName") or "") == configured:
                return idx
        return 0

    def _cycle_user(self, delta: int) -> None:
        if not self.users:
            self.scan_users(apply_to_cfg=True, silent=False)
            return
        cur = self._current_user_index()
        nxt = (cur + delta) % len(self.users)
        self.config = config_store.apply_user_to_config(self.config, self.users[nxt])
        self.dirty = True
        login = self.config["operator"].get("loginName") or ""
        uid = self.config["operator"].get("uid")
        self.set_toast(f"Account set: {login} (UID {uid}) · 已切换账号，按 s 保存", tone="info")

    def _toggle_bool(self, section: str | None, key: str, label_en: str, label_cn: str) -> None:
        target = self.config if section is None else self.config[section]
        target[key] = not bool(target.get(key))
        self.dirty = True
        state_en = "ON" if target[key] else "OFF"
        state_cn = "已开启" if target[key] else "已关闭"
        self.set_toast(f"{label_en}: {state_en} · {label_cn}{state_cn}", tone="info")

    def _cycle_theme(self, delta: int) -> None:
        nxt = _cycle_option(THEME_OPTIONS, str(self.config["theme"]), delta)
        self.config["theme"] = nxt
        self.dirty = True
        en, cn = _option_meta(THEME_OPTIONS, nxt)
        self.set_toast(f"Theme: {en} · {cn}", tone="info")

    def _cycle_filter(self, delta: int) -> None:
        nxt = _cycle_option(FILTER_OPTIONS, str(self.config["avatar"]["filterPreset"]), delta)
        self.config["avatar"]["filterPreset"] = nxt
        self.dirty = True
        en, cn = _option_meta(FILTER_OPTIONS, nxt)
        self.set_toast(f"Filter: {en} · {cn}", tone="info")

    def _cycle_pacing(self, delta: int) -> None:
        nxt = _cycle_option(PACING_OPTIONS, str(self.config["pacing"]), delta)
        self.config["pacing"] = nxt
        self.config["fast"] = (nxt == "fast")
        self.dirty = True
        en, cn = _option_meta(PACING_OPTIONS, nxt)
        self.set_toast(f"Pacing: {en} · {cn}", tone="info")

    def _cycle_exit(self, delta: int) -> None:
        nxt = _cycle_option(EXIT_OPTIONS, str(self.config["exitEffect"]), delta)
        self.config["exitEffect"] = nxt
        self.dirty = True
        en, cn = _option_meta(EXIT_OPTIONS, nxt)
        self.set_toast(f"Exit effect: {en} · {cn}", tone="info")

    def _clear_avatar_action(self) -> None:
        config_store.clear_avatar(self.config, self.project_dir)
        if self.save_config(silent=True):
            self.set_toast("Avatar cleared · 头像已清空", tone="green")

    def _import_avatar_path(self, path: Path) -> bool:
        try:
            rel_path = config_store.import_avatar(path, PROJECT_ROOT)
        except Exception as exc:  # noqa: BLE001
            self.modal = NoticeModal(
                title_en="Avatar Import Failed",
                title_cn="头像导入失败",
                body_en=f"Could not import '{path.name}': {exc}",
                body_cn="仅支持导入 PNG / JPEG / WebP 格式图片文件",
                buttons=[NoticeButton("ok", "Close", "关闭", primary=True)],
                tone="red",
            )
            return False

        self.config["avatarPath"] = rel_path
        self.config["avatar"]["src"] = rel_path
        if self.save_config(silent=True):
            self.set_toast(f"Avatar updated: {path.name} · 头像已更新并保存", tone="green")
        return True

    def open_avatar_picker(self) -> None:
        pics = Path.home() / "Pictures"
        start_dir = pics if pics.is_dir() else Path.home()
        picker = FilePickerModal(current_dir=start_dir)
        picker.reload()
        self.modal = picker

    def _open_operator_input(self, field_key: str, title_en: str, title_cn: str, hint_en: str, hint_cn: str) -> None:
        current = str(self.config["operator"].get(field_key) or "")

        def _submit(new_val: str) -> None:
            cleaned = new_val.strip()
            if not cleaned:
                return
            self.config["operator"][field_key] = cleaned
            self.dirty = True
            self.set_toast(f"{title_en} updated (press s to save) · 已更新，按 s 保存", tone="info")

        self.modal = TextModal(
            title_en=title_en,
            title_cn=title_cn,
            hint_en=hint_en,
            hint_cn=hint_cn,
            value=current,
            cursor=len(current),
            on_submit=_submit,
        )

    def _open_zoom_preview(self) -> None:
        self.modal = ZoomPreviewModal()

    def _launch_preview(self, fullscreen: bool) -> None:
        if not self.save_config(silent=True):
            return
        if not HOST_SCRIPT_PATH.is_file():
            self.modal = NoticeModal(
                title_en="Preview Host Missing",
                title_cn="找不到预览宿主程序",
                body_en="Preview host module was not found in the greeter/ directory.",
                body_cn="未找到预览宿主程序，请检查项目 greeter/ 目录完整性后重试",
                buttons=[NoticeButton("ok", "Close", "关闭", primary=True)],
                tone="red",
            )
            return
        if self._preview_proc is not None and self._preview_proc.poll() is None:
            self.set_toast(
                "Preview already running · 预览窗口已在运行中",
                tone="accent",
            )
            return

        cmd = [
            sys.executable,
            str(HOST_SCRIPT_PATH),
            "--preview",
            "--config",
            str(self.config_path),
        ]
        if fullscreen:
            cmd.append("--fullscreen")
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(PROJECT_ROOT),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,
            )
        except OSError as exc:
            self.set_toast(f"Preview failed: {exc}", tone="red", duration=6.0)
            return

        self._preview_proc = proc
        mode_en = "Fullscreen" if fullscreen else "Windowed"
        mode_cn = "全屏预览已启动" if fullscreen else "窗口预览已启动"
        self.set_toast(f"Preview launched ({mode_en}) · {mode_cn}", tone="green")

        def _watch() -> None:
            tail: deque[str] = deque(maxlen=15)
            if proc.stderr is not None:
                try:
                    for line in proc.stderr:
                        tail.append(line.rstrip())
                except OSError:
                    pass
                finally:
                    try:
                        proc.stderr.close()
                    except OSError:
                        pass
            rc = proc.wait()
            self._event_queue.put(("preview_exit", (proc, rc, "\n".join(tail).strip())))

        threading.Thread(target=_watch, daemon=True).start()

    def request_apply_sync(self) -> None:
        if not self.save_config(silent=True):
            return
        if not config_store.SYSTEM_CTL_PATH.exists():
            self.modal = NoticeModal(
                title_en="System Not Yet Installed",
                title_cn="系统部署组件尚未安装",
                body_en="System control helper is not installed yet. Run this in the project root first:",
                body_cn="系统部署组件尚未安装，请先在项目根目录执行以下命令完成首次部署：",
                command=INSTALL_COMMAND,
                buttons=[NoticeButton("ok", "Close", "关闭", primary=True)],
                tone="accent",
            )
            return

        self.modal = NoticeModal(
            title_en="Apply & Sync to System",
            title_cn="同步配置并应用到系统",
            body_en="This saves config.json and runs the privileged system sync helper. The TUI will pause while sudo runs.",
            body_cn="将暂离终端界面并执行提权同步命令，完成后按回车返回配置界面。",
            command="sudo [system control helper] sync --apply-dm",
            buttons=[
                NoticeButton("run", "Run Sync", "确认执行", primary=True, callback=self._execute_apply_sync),
                NoticeButton("cancel", "Cancel", "取消", primary=False),
            ],
            tone="accent",
        )

    def _execute_apply_sync(self) -> None:
        term = self._terminal
        if term is None:
            return
        cmd = [
            "sudo",
            str(config_store.SYSTEM_CTL_PATH),
            "sync",
            str(PROJECT_ROOT),
            "--apply-dm",
        ]
        rc = 1
        err_note = ""
        with term.suspended():
            print("Ubuntu Boot Animation · Sync & Apply to System")
            print("同步配置并应用到系统")
            print("────────────────────────────────────────────────────────────")
            print("Target:", str(PROJECT_ROOT))
            print("Action: privileged sync (--apply-dm)")
            print()
            try:
                proc = subprocess.run(cmd, cwd=str(PROJECT_ROOT), check=False)
                rc = proc.returncode
            except OSError as exc:
                err_note = str(exc)
            print()
            if err_note:
                print(f"Error: {err_note}")
                print(f"错误：{err_note}")
            elif rc == 0:
                print("Done (exit 0). Takes effect on next reboot.")
                print("同步成功，重启后生效。")
            else:
                print(f"Exited with code {rc}.")
                print(f"命令退出，返回码：{rc}。")
            try:
                print("\nPress Enter to return to boot-ani...")
                input("按 Enter 返回界面...")
            except (EOFError, KeyboardInterrupt):
                pass

        self.refresh_deployment_status(silent=True)
        if err_note:
            self.set_toast(f"Sync error: {err_note}", tone="red", duration=6.0)
        elif rc == 0:
            self.set_toast("Synced & applied (reboot to take effect) · 已同步应用", tone="green", duration=6.0)
        else:
            self.set_toast(f"Sync exited with code {rc} · 同步失败", tone="red", duration=6.0)

    def _request_quit(self) -> None:
        if not self.dirty:
            self._should_quit = True
            return
        self.modal = NoticeModal(
            title_en="Unsaved Changes",
            title_cn="存在未保存的修改",
            body_en="Save changes to config.json before exiting boot-ani?",
            body_cn="退出前是否将当前修改保存到 config.json？",
            buttons=[
                NoticeButton(
                    "save",
                    "Save & Quit",
                    "保存并退出",
                    primary=True,
                    callback=self._save_and_quit,
                ),
                NoticeButton(
                    "discard",
                    "Discard",
                    "放弃修改",
                    primary=False,
                    callback=self._force_quit,
                ),
                NoticeButton("cancel", "Cancel", "取消", primary=False),
            ],
            tone="accent",
        )

    def _save_and_quit(self) -> None:
        if self.save_config(silent=True):
            self._should_quit = True

    def _force_quit(self) -> None:
        self._should_quit = True

    def _run_zenity_picker(self, picker: FilePickerModal) -> None:
        if not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
            self.set_toast("No GUI display available for zenity · 当前无图形显示环境", tone="accent")
            return
        if not shutil.which("zenity"):
            self.set_toast("zenity is not installed · 未安装 zenity", tone="accent")
            return
        try:
            proc = subprocess.run(
                [
                    "zenity",
                    "--file-selection",
                    "--title=Select Avatar Image / 选择头像图片",
                    f"--filename={picker.current_dir}/",
                    "--file-filter=Images | *.png *.jpg *.jpeg *.webp",
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=120.0,
                check=False,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            self.set_toast(f"zenity error: {exc}", tone="red")
            return
        selected = proc.stdout.strip()
        if proc.returncode == 0 and selected:
            target = Path(selected)
            self.modal = None
            self._import_avatar_path(target)

    # ── Section Items Builder ───────────────────────────────────────────────

    def _items_for_section(self, idx: int) -> list[SettingItem]:
        cfg = self.config
        op = cfg["operator"]
        sys_cfg = cfg["system"]
        bat = sys_cfg.get("battery") if isinstance(sys_cfg.get("battery"), dict) else {}
        audio = cfg["audio"]
        sec_key = SECTIONS[idx].key

        if sec_key == "boot":
            intro_on = bool(cfg["introEnabled"])
            _, dm_en, dm_cn = _format_dm_status(self.system_status)
            installed = bool(self.system_status.get("isInstalled"))
            dm_style = (
                Palette.PANEL_GREEN
                if self.system_status.get("greetdEnabled")
                else (Palette.PANEL_BLUE if installed else Palette.PANEL_ACCENT_SOFT)
            )
            dm_focus_style = (
                Palette.ACTIVE_GREEN
                if self.system_status.get("greetdEnabled")
                else (Palette.ACTIVE_BLUE if installed else Palette.ACTIVE_ACCENT)
            )
            return [
                SettingItem(
                    key="introEnabled",
                    label_en="Boot Intro Animation",
                    label_cn="开机开场动画特效",
                    val_en="● ON" if intro_on else "○ OFF",
                    val_cn="已开启" if intro_on else "已关闭 (恢复默认 GDM)",
                    kind="toggle",
                    hint_en="Toggle boot intro switch; OFF restores default Ubuntu GDM after Apply.",
                    hint_cn="控制开机动画总开关；关闭并同步应用后恢复 Ubuntu 默认 GDM。",
                    val_style=Palette.PANEL_GREEN if intro_on else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_GREEN if intro_on else ACTIVE_TOGGLE_OFF,
                    on_cycle=lambda _d: self._toggle_bool(None, "introEnabled", "Boot Intro", "开机动画"),
                    on_activate=lambda: self._toggle_bool(None, "introEnabled", "Boot Intro", "开机动画"),
                ),
                SettingItem(
                    key="dm_status",
                    label_en="Display Manager Status",
                    label_cn="当前显示管理器",
                    val_en=dm_en,
                    val_cn=dm_cn,
                    kind="readonly",
                    hint_en="Live systemd check of greetd.service / gdm.service and system control helper.",
                    hint_cn="实时检测 greetd / GDM 服务启用状态及系统级控制脚本部署情况。",
                    val_style=dm_style,
                    val_focus_style=dm_focus_style,
                ),
                SettingItem(
                    key="apply_sync",
                    label_en="Apply & Sync to System",
                    label_cn="同步配置并应用到系统",
                    val_en="▸ Execute" if installed else "▸ Install Req.",
                    val_cn="按 Enter 执行 sudo 同步" if installed else "需先运行安装脚本",
                    kind="action",
                    hint_en="Saves config.json, suspends TUI, and runs privileged system sync (--apply-dm).",
                    hint_cn="保存 config.json 后暂离界面执行提权同步；若尚未安装将显示部署命令。",
                    val_style=Palette.PANEL_ACCENT,
                    val_focus_style=Palette.ACTIVE_ACCENT,
                    on_activate=self.request_apply_sync,
                ),
                SettingItem(
                    key="refresh_dm",
                    label_en="Refresh Deployment Status",
                    label_cn="刷新系统部署状态",
                    val_en="▸ Refresh",
                    val_cn="按 Enter 重新检测",
                    kind="action",
                    hint_en="Re-queries systemd display-manager symlink and installed helper paths.",
                    hint_cn="重新查询 systemd 显示管理器软链接与系统安装路径状态。",
                    val_style=Palette.PANEL_BLUE,
                    val_focus_style=Palette.ACTIVE_BLUE,
                    on_activate=lambda: self.refresh_deployment_status(silent=False),
                ),
            ]

        if sec_key == "appearance":
            theme_en, theme_cn = _option_meta(THEME_OPTIONS, str(cfg["theme"]))
            avatar_raw = str(cfg.get("avatarPath") or cfg["avatar"]["src"]).strip()
            avatar_en, avatar_cn = _format_avatar_name(avatar_raw)
            avatar_val_cn = "未设置 · 按 Enter 导入" if not avatar_raw else f"{avatar_cn} · 按 Enter 更换"
            filter_en, filter_cn = _option_meta(FILTER_OPTIONS, str(cfg["avatar"]["filterPreset"]))
            return [
                SettingItem(
                    key="theme",
                    label_en="Interface Theme",
                    label_cn="界面明暗主题",
                    val_en=f"‹ {theme_en} ›",
                    val_cn=theme_cn,
                    kind="cycle",
                    hint_en="Switch greeter UI between dark and light themes (←/→ or Space).",
                    hint_cn="切换开场动画界面的明暗配色方案，使用方向键或空格键切换。",
                    on_cycle=self._cycle_theme,
                    on_activate=lambda: self._cycle_theme(1),
                ),
                SettingItem(
                    key="avatar",
                    label_en="Avatar Image",
                    label_cn="登录头像图片",
                    val_en=f"▸ {avatar_en}",
                    val_cn=avatar_val_cn,
                    kind="picker",
                    hint_en="Press Enter to open the TUI file picker (PNG, JPG, WebP). Press g inside for zenity.",
                    hint_cn="按 Enter 打开内置文件浏览器选择头像 (支持 PNG/JPG/WebP，内按 g 调用 zenity)。",
                    val_style=Palette.PANEL_ACCENT_SOFT if avatar_raw else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_ACCENT if avatar_raw else Palette.ACTIVE_SECONDARY,
                    on_activate=self.open_avatar_picker,
                ),
                SettingItem(
                    key="filterPreset",
                    label_en="Avatar Filter Preset",
                    label_cn="头像滤镜预设",
                    val_en=f"‹ {filter_en} ›",
                    val_cn=filter_cn,
                    kind="cycle",
                    hint_en="Cycle SVG filter preset (press v for Raw/Filter, z for high-res Zoom).",
                    hint_cn="切换头像 SVG 滤镜预设（按 v 切换原图/滤镜，按 z 全屏放大预览）。",
                    on_cycle=self._cycle_filter,
                    on_activate=lambda: self._cycle_filter(1),
                ),
                SettingItem(
                    key="clear_avatar",
                    label_en="Clear Avatar",
                    label_cn="清空头像",
                    val_en="▸ Clear",
                    val_cn="清空为纯空白线框" if avatar_raw else "当前已留空",
                    kind="action",
                    hint_en="Clears avatarPath/avatar.src, removes custom-avatar files, and saves config.json.",
                    hint_cn="清空头像路径、移除自定义头像文件并立即保存，开机画面显示纯空白线框。",
                    val_style=Palette.PANEL_BLUE if avatar_raw else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_BLUE if avatar_raw else Palette.ACTIVE_SECONDARY,
                    on_activate=self._clear_avatar_action,
                ),
            ]

        if sec_key == "playback":
            skip_on = bool(cfg["allowSkip"])
            voice_on = bool(audio["voiceEnabled"])
            sfx_on = bool(audio["sfxEnabled"])
            pacing_en, pacing_cn = _option_meta(PACING_OPTIONS, str(cfg["pacing"]))
            exit_en, exit_cn = _option_meta(EXIT_OPTIONS, str(cfg["exitEffect"]))
            return [
                SettingItem(
                    key="allowSkip",
                    label_en="Allow Skip Animation",
                    label_cn="允许跳过开场动画",
                    val_en="● ON" if skip_on else "○ OFF",
                    val_cn="可按 Esc 跳过" if skip_on else "不可跳过",
                    kind="toggle",
                    hint_en="No Skip button inside animation; when ON, Esc skips post-auth playback.",
                    hint_cn="动画画面中不显示 Skip 按钮；开启后可在认证完成播放阶段按 Esc 跳过。",
                    val_style=Palette.PANEL_GREEN if skip_on else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_GREEN if skip_on else ACTIVE_TOGGLE_OFF,
                    on_cycle=lambda _d: self._toggle_bool(None, "allowSkip", "Allow Skip", "允许跳过"),
                    on_activate=lambda: self._toggle_bool(None, "allowSkip", "Allow Skip", "允许跳过"),
                ),
                SettingItem(
                    key="pacing",
                    label_en="Animation Pacing",
                    label_cn="动画播放节奏",
                    val_en=f"‹ {pacing_en} ›",
                    val_cn=pacing_cn,
                    kind="cycle",
                    hint_en="Syncs both config.pacing and config.fast fields (full 9.8s or fast 5.2s).",
                    hint_cn="同步写入 pacing 与 fast 字段，可选择完整节奏或快速节奏。",
                    on_cycle=self._cycle_pacing,
                    on_activate=lambda: self._cycle_pacing(1),
                ),
                SettingItem(
                    key="exitEffect",
                    label_en="Exit Transition",
                    label_cn="退场过渡效果",
                    val_en=f"‹ {exit_en} ›",
                    val_cn=exit_cn,
                    kind="cycle",
                    hint_en="Choose transition effect played after authentication before entering the desktop.",
                    hint_cn="选择身份认证完成后进入桌面的退场过渡特效。",
                    on_cycle=self._cycle_exit,
                    on_activate=lambda: self._cycle_exit(1),
                ),
                SettingItem(
                    key="voiceEnabled",
                    label_en="Voiceover",
                    label_cn="开场语音播报",
                    val_en="● ON" if voice_on else "○ OFF",
                    val_cn="已开启" if voice_on else "已静音",
                    kind="toggle",
                    hint_en="Enable or disable intro voiceover narration (config.audio.voiceEnabled).",
                    hint_cn="开关开场动画语音播报提示音 (audio.voiceEnabled)。",
                    val_style=Palette.PANEL_GREEN if voice_on else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_GREEN if voice_on else ACTIVE_TOGGLE_OFF,
                    on_cycle=lambda _d: self._toggle_bool("audio", "voiceEnabled", "Voiceover", "语音播报"),
                    on_activate=lambda: self._toggle_bool("audio", "voiceEnabled", "Voiceover", "语音播报"),
                ),
                SettingItem(
                    key="sfxEnabled",
                    label_en="Sound Effects",
                    label_cn="界面提示音效",
                    val_en="● ON" if sfx_on else "○ OFF",
                    val_cn="已开启" if sfx_on else "已静音",
                    kind="toggle",
                    hint_en="Enable or disable UI transition sound effects (config.audio.sfxEnabled).",
                    hint_cn="开关阶段切换与状态反馈音效 (audio.sfxEnabled)。",
                    val_style=Palette.PANEL_GREEN if sfx_on else Palette.PANEL_MUTED,
                    val_focus_style=Palette.ACTIVE_GREEN if sfx_on else ACTIVE_TOGGLE_OFF,
                    on_cycle=lambda _d: self._toggle_bool("audio", "sfxEnabled", "SFX", "界面音效"),
                    on_activate=lambda: self._toggle_bool("audio", "sfxEnabled", "SFX", "界面音效"),
                ),
                SettingItem(
                    key="preview_window",
                    label_en="Play Windowed Preview",
                    label_cn="播放窗口预览",
                    val_en="▸ Launch (p)",
                    val_cn="自动保存并启动",
                    kind="action",
                    hint_en="Auto-saves config.json and launches the preview window detached.",
                    hint_cn="自动保存配置并在后台独立启动窗口预览，不影响当前终端界面。",
                    val_style=Palette.PANEL_ACCENT,
                    val_focus_style=Palette.ACTIVE_ACCENT,
                    on_activate=lambda: self._launch_preview(False),
                ),
                SettingItem(
                    key="preview_full",
                    label_en="Play Fullscreen Preview",
                    label_cn="播放全屏预览",
                    val_en="▸ Launch (P)",
                    val_cn="自动保存并全屏启动",
                    kind="action",
                    hint_en="Auto-saves config.json and launches the preview window in fullscreen.",
                    hint_cn="自动保存配置并在后台启动全屏预览，自动避免重复多开。",
                    val_style=Palette.PANEL_ACCENT,
                    val_focus_style=Palette.ACTIVE_ACCENT,
                    on_activate=lambda: self._launch_preview(True),
                ),
            ]

        if sec_key == "operator":
            login = str(op.get("loginName") or "—")
            uid_str = f"UID {op['uid']}" if op.get("uid") is not None else "UID —"
            if self.users:
                u_idx = self._current_user_index()
                cur_u = self.users[u_idx]
                acct_val = f"‹ {cur_u.get('loginName', '')} (UID {cur_u.get('uid', '')}) ›"
                acct_cn = f"共 {len(self.users)} 个本地用户 · ←/→ 切换"
                acct_kind = "cycle"
            else:
                acct_val = f"{login} ({uid_str})"
                acct_cn = "尚未扫描，先执行上方读取操作"
                acct_kind = "readonly"

            return [
                SettingItem(
                    key="scan_users",
                    label_en="Scan Local System Users",
                    label_cn="读取本机系统用户",
                    val_en="▸ Scan (r)",
                    val_cn="扫描 /etc/passwd",
                    kind="action",
                    hint_en="Runs system_probe.probe_users() and applies the matched or primary account.",
                    hint_cn="从 /etc/passwd 与 /etc/group 扫描真实用户并同步账户元数据。",
                    val_style=Palette.PANEL_ACCENT,
                    val_focus_style=Palette.ACTIVE_ACCENT,
                    on_activate=lambda: self.scan_users(apply_to_cfg=True, silent=False),
                ),
                SettingItem(
                    key="login_account",
                    label_en="System Login Account",
                    label_cn="本机系统用户",
                    val_en=acct_val,
                    val_cn=acct_cn,
                    kind=acct_kind,
                    hint_en="Cycle discovered Linux PAM accounts; updates loginName, UID, home, shell, group, display name.",
                    hint_cn="切换已识别的 Linux 登录账号，自动联动更新用户元数据与默认显示名称。",
                    on_cycle=self._cycle_user if self.users else None,
                    on_activate=(lambda: self._cycle_user(1)) if self.users else None,
                ),
                SettingItem(
                    key="op_name",
                    label_en="Operator Display Name",
                    label_cn="动画显示名称",
                    val_en=f"▸ {op.get('name') or '—'}",
                    val_cn="按 Enter 编辑文本",
                    kind="input",
                    hint_en="Display name rendered prominently inside the greeter boot sequence (e.g. User).",
                    hint_cn="开机登录动画中展示的大写操作员显示名称，按 Enter 打开输入框。",
                    on_activate=lambda: self._open_operator_input(
                        "name",
                        "Operator Display Name",
                        "动画显示名称",
                        "Enter the display name shown in the greeter (e.g. User).",
                        "输入登录动画中展示的操作员名称（如 User），按 Enter 确认。",
                    ),
                ),
                SettingItem(
                    key="op_role",
                    label_en="Operator Role",
                    label_cn="操作员角色标签",
                    val_en=f"▸ {op.get('role') or '—'}",
                    val_cn="按 Enter 编辑文本",
                    kind="input",
                    hint_en="Secondary role subtitle shown beneath the operator identity (e.g. ROOT // OPERATOR).",
                    hint_cn="操作员身份下方展示的角色标签文本，按 Enter 打开输入框。",
                    on_activate=lambda: self._open_operator_input(
                        "role",
                        "Operator Role",
                        "操作员角色标签",
                        "Enter the role badge text (e.g. SYSTEM OPERATOR).",
                        "输入操作员角色标签文本，按 Enter 确认。",
                    ),
                ),
                SettingItem(
                    key="op_id",
                    label_en="Operator ID",
                    label_cn="操作员编号",
                    val_en=f"▸ {op.get('id') or '—'}",
                    val_cn="按 Enter 编辑文本",
                    kind="input",
                    hint_en="Short operator code displayed on the HUD telemetry card (e.g. OP-001).",
                    hint_cn="在 HUD 卡片上显示的操作员短编号（如 OP-01 或 OP-001）。",
                    on_activate=lambda: self._open_operator_input(
                        "id",
                        "Operator ID",
                        "操作员编号",
                        "Enter the operator identifier code (e.g. OP-001).",
                        "输入操作员编号，按 Enter 确认。",
                    ),
                ),
                SettingItem(
                    key="ro_login_uid",
                    label_en="Login & UID",
                    label_cn="登录账号与标识",
                    val_en=f"{login} · {uid_str}",
                    val_cn=f"上次登录: {op.get('lastLogin') or '—'}",
                    kind="readonly",
                    hint_en="Read-only PAM login name, numeric UID, and last login timestamp.",
                    hint_cn="只读系统登录名、数字 UID 以及最近登录时间。",
                    val_style=Palette.PANEL_SECONDARY,
                    val_focus_style=Palette.ACTIVE_SECONDARY,
                ),
                SettingItem(
                    key="ro_home_shell",
                    label_en="Home & Shell",
                    label_cn="主目录与终端",
                    val_en=_join_nonempty([str(op.get("home") or ""), str(op.get("shell") or "")]),
                    val_cn="从系统账户自动读取",
                    kind="readonly",
                    hint_en="Read-only user home directory and detected shell version.",
                    hint_cn="只读用户主目录路径及默认 Shell 版本。",
                    val_style=Palette.PANEL_SECONDARY,
                    val_focus_style=Palette.ACTIVE_SECONDARY,
                ),
                SettingItem(
                    key="ro_group_host",
                    label_en="Group & Host",
                    label_cn="用户组与主机名",
                    val_en=_join_nonempty([str(op.get("group") or ""), str(op.get("host") or "")]),
                    val_cn="权限组与当前主机",
                    kind="readonly",
                    hint_en="Read-only primary/sudo group and hostname saved in operator metadata.",
                    hint_cn="只读主/管理用户组以及当前写入操作员信息的主机名。",
                    val_style=Palette.PANEL_SECONDARY,
                    val_focus_style=Palette.ACTIVE_SECONDARY,
                ),
            ]

        # Section 5: Hardware Telemetry
        os_base = " ".join(
            p for p in (str(sys_cfg.get("osName") or ""), str(sys_cfg.get("osVersion") or "")) if p
        )
        os_code = str(sys_cfg.get("osCodename") or "")
        pct = bat.get("percent")
        pct_str = f"{pct}%" if isinstance(pct, int) else ""
        return [
            SettingItem(
                key="scan_hw",
                label_en="Scan Computer Hardware",
                label_cn="读取本机电脑配置",
                val_en="▸ Scan (r)",
                val_cn="重新探测硬件与系统",
                kind="action",
                hint_en="Runs probe_system() and updates in-memory config (press s to save).",
                hint_cn="扫描本机硬件、显示、网络与电源信息并更新内存配置，按 s 写入磁盘。",
                val_style=Palette.PANEL_ACCENT,
                val_focus_style=Palette.ACTIVE_ACCENT,
                on_activate=self.scan_hardware,
            ),
            SettingItem(
                key="hw_os",
                label_en="Operating System",
                label_cn="操作系统",
                val_en=os_base or "—",
                val_cn=os_code or "—",
                kind="readonly",
                hint_en="Detected from /etc/os-release (name, version, and codename).",
                hint_cn="采集自 /etc/os-release 的发行版名称、版本与代号。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
            SettingItem(
                key="hw_kernel",
                label_en="Kernel & Init",
                label_cn="内核与初始化",
                val_en=_join_nonempty([str(sys_cfg.get("kernel") or ""), str(sys_cfg.get("arch") or "")]),
                val_cn=_join_nonempty([str(sys_cfg.get("initSystem") or ""), str(sys_cfg.get("pkgManager") or "")]),
                kind="readonly",
                hint_en="Linux kernel release, CPU architecture, init system, and package managers.",
                hint_cn="内核版本、处理器架构、初始化系统及包管理器信息。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
            SettingItem(
                key="hw_desktop",
                label_en="Desktop & Display",
                label_cn="桌面与显示",
                val_en=_join_nonempty([str(sys_cfg.get("desktopEnv") or ""), str(sys_cfg.get("displayServer") or "")]),
                val_cn=_join_nonempty([str(sys_cfg.get("resolution") or ""), str(sys_cfg.get("drmMode") or "")]),
                kind="readonly",
                hint_en="Desktop shell, display protocol, primary monitor resolution, and DRM mode.",
                hint_cn="桌面环境、显示服务器协议、主屏分辨率与 DRM/KMS 模式。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
            SettingItem(
                key="hw_cpu",
                label_en="Processor (CPU)",
                label_cn="处理器",
                val_en=str(sys_cfg.get("cpu") or "—"),
                val_cn=str(sys_cfg.get("arch") or "—"),
                kind="readonly",
                hint_en="Model name extracted from /proc/cpuinfo.",
                hint_cn="采集自 /proc/cpuinfo 的处理器型号。",
                val_style=Palette.PANEL,
                val_focus_style=Palette.ACTIVE_BOLD,
            ),
            SettingItem(
                key="hw_gpu",
                label_en="Graphics (GPU)",
                label_cn="图形处理器",
                val_en=str(sys_cfg.get("gpu") or "—"),
                val_cn="lspci 优先独立显卡",
                kind="readonly",
                hint_en="Primary GPU identified via lspci (discrete GPU prioritized).",
                hint_cn="通过 lspci 识别的主显卡名称（优先显示独立显卡）。",
                val_style=Palette.PANEL,
                val_focus_style=Palette.ACTIVE_BOLD,
            ),
            SettingItem(
                key="hw_ram",
                label_en="Memory (RAM)",
                label_cn="系统内存",
                val_en=str(sys_cfg.get("ram") or "—"),
                val_cn="标准容量规格",
                kind="readonly",
                hint_en="Total system memory derived from /proc/meminfo.",
                hint_cn="采集自 /proc/meminfo 的物理内存容量。",
                val_style=Palette.PANEL,
                val_focus_style=Palette.ACTIVE_BOLD,
            ),
            SettingItem(
                key="hw_net",
                label_en="Network & Security",
                label_cn="网络与安全",
                val_en=_join_nonempty([str(sys_cfg.get("networkShort") or ""), str(sys_cfg.get("uefiStatus") or "")]),
                val_cn=_join_nonempty([str(sys_cfg.get("securityTag") or ""), str(sys_cfg.get("tpmStatus") or "")]),
                kind="readonly",
                hint_en="Active network link, UEFI/Secure Boot status, AppArmor LSM, and TPM state.",
                hint_cn="当前网络接口、UEFI 引导模式、安全模块及 TPM 状态。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
            SettingItem(
                key="hw_power",
                label_en="Power & Battery",
                label_cn="电源与电池",
                val_en=_join_nonempty([str(bat.get("device") or "").upper(), str(bat.get("badge") or ""), pct_str]),
                val_cn=_join_nonempty([str(bat.get("profile") or ""), str(bat.get("temp") or ""), str(bat.get("powerDetail") or "")]),
                kind="readonly",
                hint_en="Power supply status, charge level, ACPI profile, thermal reading, and energy.",
                hint_cn="电源与电池电量、性能档位、温度与充放电详情。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
            SettingItem(
                key="hw_fs",
                label_en="Filesystem & Audio",
                label_cn="文件系统与音频",
                val_en=_join_nonempty([str(sys_cfg.get("filesystem") or ""), str(sys_cfg.get("audioStack") or "")]),
                val_cn=" / ".join(str(b) for b in (cfg.get("systemBadges") or [])),
                kind="readonly",
                hint_en="Root mount filesystem type, audio subsystem, and HUD badge tokens.",
                hint_cn="根分区文件系统类型、音频栈及动画 HUD 徽章列表。",
                val_style=Palette.PANEL_SECONDARY,
                val_focus_style=Palette.ACTIVE_SECONDARY,
            ),
        ]

    # ── Rendering ───────────────────────────────────────────────────────────

    def render_buffer(self, cols: int, rows: int) -> ScreenBuffer:
        buf = ScreenBuffer(cols, rows, Palette.CANVAS)
        self._hit_rects = []

        if cols < MIN_COLS_WARN or rows < MIN_ROWS_WARN:
            self._render_too_small(buf)
            return buf

        self._render_header(buf, cols)
        main_y = 2
        footer_h = 2
        main_h = max(6, rows - main_y - footer_h)

        left_w = 26 if cols < 88 else (28 if cols < 96 else (30 if cols < 118 else 32))
        gap = 1
        right_x = left_w + gap
        right_w = cols - right_x

        self._render_left_rail(buf, 0, main_y, left_w, main_h)
        self._render_right_panel(buf, right_x, main_y, right_w, main_h)
        self._render_footer(buf, 0, rows - footer_h, cols)

        if self.modal is not None:
            self._render_modal(buf)

        return buf

    def _render_too_small(self, buf: ScreenBuffer) -> None:
        bw = min(buf.width, 52)
        bh = min(buf.height, 8)
        bx = (buf.width - bw) // 2
        by = (buf.height - bh) // 2
        buf.draw_box(
            bx,
            by,
            bw,
            bh,
            title_spans=[("[!]", Palette.TITLE_NUM_ON), (" TERMINAL TOO SMALL ", Palette.TITLE_TEXT_ON)],
            border_style=Palette.BORDER_ON,
            fill_style=Palette.PANEL,
        )
        inner_w = max(1, bw - 4)
        mid = by + bh // 2
        if bh >= 6:
            start_y = by + max(1, (bh - 4) // 2)
            buf.put_text(bx + 2, start_y, f"Resize to >= 80x24 (now {buf.width}x{buf.height})", Palette.PANEL_BOLD, inner_w, "center")
            buf.put_text(bx + 2, start_y + 1, "请放大终端窗口至至少 80×24 字符", Palette.PANEL_SECONDARY, inner_w, "center")
            buf.put_text(bx + 2, start_y + 2, "Press q to quit", Palette.PANEL_MUTED, inner_w, "center")
            buf.put_text(bx + 2, start_y + 3, "按 q 退出", Palette.PANEL_MUTED, inner_w, "center")
        else:
            buf.put_text(bx + 2, mid, f"Min 80x24 (now {buf.width}x{buf.height})", Palette.PANEL_BOLD, inner_w, "center")

    def _render_header(self, buf: ScreenBuffer, cols: int) -> None:
        # Row 0: brand on left, status pills on right
        left_spans = [
            (" ", Palette.CANVAS),
            ("UBUNTU BOOT ANIMATION", Palette.CANVAS_TITLE),
            (" · ", Palette.CANVAS_MUTED),
            ("boot-ani", Palette.CANVAS_ACCENT),
            (" · ", Palette.CANVAS_MUTED),
            (APP_VERSION, Palette.CANVAS_SECONDARY),
        ]
        dm_pill, _, _ = _format_dm_status(self.system_status)
        greetd = bool(self.system_status.get("greetdEnabled"))
        dm_style = Palette.PILL_GREEN if greetd else Palette.PILL_BLUE
        intro_on = bool(self.config["introEnabled"])
        intro_pill = " INTRO: ON " if intro_on else " INTRO: OFF "
        intro_style = Palette.PILL_GREEN if intro_on else Palette.PILL_MUTED
        save_pill = " MODIFIED ● " if self.dirty else " SAVED "
        save_style = Palette.PILL_ACCENT if self.dirty else Palette.PILL_GREEN

        pills: list[tuple[str, Style]] = [
            (f" {dm_pill} ", dm_style),
            (" ", Palette.CANVAS),
            (intro_pill, intro_style),
            (" ", Palette.CANVAS),
            (save_pill, save_style),
            (" ", Palette.CANVAS),
        ]
        pills_w = sum(display_width(t) for t, _ in pills)
        left_max = max(12, cols - pills_w - 1)
        buf.put_spans(0, 0, left_spans, max_width=left_max)
        if pills_w < cols - 8:
            buf.put_spans(cols - pills_w, 0, pills, max_width=pills_w)

        # Row 1: Chinese subtitle + user@host
        op = self.config["operator"]
        user_name = str(op.get("loginName") or os.environ.get("USER") or "user")
        host_name = str(op.get("host") or self.config["system"].get("host") or "localhost")
        host_label = f"{user_name}@{host_name} "
        host_w = display_width(host_label)
        buf.put_text(1, 1, "开机登录动画终端配置工具", Palette.CANVAS_SECONDARY, max_width=max(8, cols - host_w - 2))
        if host_w < cols - 2:
            buf.put_text(cols - host_w, 1, host_label, Palette.CANVAS_MUTED, max_width=host_w)

    def _render_left_rail(self, buf: ScreenBuffer, x: int, y: int, w: int, h: int) -> None:
        self._nav_rect = (x, y, w, h)
        use_dividers = h >= 24
        sec_h = (len(SECTIONS) * 2 + (len(SECTIONS) - 1) + 2) if use_dividers else (len(SECTIONS) * 2 + 2)
        if sec_h > h:
            sec_h = h
            use_dividers = False
        sum_h = h - sec_h
        show_summary = sum_h >= 5

        nav_focused = self.focus_pane == "nav" and self.modal is None
        buf.draw_box(
            x,
            y,
            w,
            sec_h,
            title_spans=[
                ("[1]", Palette.TITLE_NUM_ON if nav_focused else Palette.TITLE_NUM_OFF),
                (" SECTIONS ", Palette.TITLE_TEXT_ON if nav_focused else Palette.TITLE_TEXT_OFF),
            ],
            border_style=Palette.BORDER_ON if nav_focused else Palette.BORDER_OFF,
            fill_style=Palette.PANEL,
        )

        cur_y = y + 1
        inner_w = max(1, w - 2)
        for i, sec in enumerate(SECTIONS):
            if cur_y + 1 >= y + sec_h - 1:
                break
            active = i == self.section_idx
            bg_style = Palette.ACTIVE if active else Palette.PANEL
            if active:
                buf.fill_rect(x + 1, cur_y, inner_w, 2, " ", bg_style)
                buf.put_cell(x + 1, cur_y, "▎", Palette.ACTIVE_BAR)
                buf.put_cell(x + 1, cur_y + 1, "▎", Palette.ACTIVE_BAR)
                num_st = Palette.ACTIVE_ACCENT
                en_st = Palette.ACTIVE_BOLD
                cn_st = Palette.ACTIVE_SECONDARY
            else:
                num_st = Palette.PANEL_MUTED
                en_st = Palette.PANEL
                cn_st = Palette.PANEL_SECONDARY

            text_x = x + 3
            text_w = max(1, w - 5)
            buf.put_spans(
                text_x,
                cur_y,
                [(f"{sec.number} ", num_st), (sec.title_en, en_st)],
                max_width=text_w,
            )
            buf.put_text(text_x + 2, cur_y + 1, sec.title_cn, cn_st, max_width=max(1, text_w - 2))
            self._hit_rects.append(HitRect(x + 1, cur_y, inner_w, 2, "section", i))
            cur_y += 2
            if use_dividers and i < len(SECTIONS) - 1 and cur_y < y + sec_h - 1:
                buf.hline(x + 2, cur_y, max(1, w - 4), "─", Palette.PANEL_DIVIDER)
                cur_y += 1

        if show_summary:
            self._render_summary_box(buf, x, y + sec_h, w, sum_h)

    def _render_summary_box(self, buf: ScreenBuffer, x: int, y: int, w: int, h: int) -> None:
        buf.draw_box(
            x,
            y,
            w,
            h,
            title_spans=[("[0]", Palette.TITLE_NUM_OFF), (" SUMMARY ", Palette.TITLE_TEXT_OFF)],
            border_style=Palette.BORDER_OFF,
            fill_style=Palette.PANEL,
        )
        cfg = self.config
        op = cfg["operator"]
        sys_cfg = cfg["system"]
        dm_pill, _, _ = _format_dm_status(self.system_status)
        dm_short = dm_pill.replace("DM: ", "")
        avatar_raw = str(cfg.get("avatarPath") or cfg["avatar"]["src"]).strip()
        avatar_name, _ = _format_avatar_name(avatar_raw)
        avatar_style = Palette.PANEL_MUTED if not avatar_raw else Palette.PANEL_SECONDARY
        user_short = str(op.get("loginName") or op.get("name") or "—")

        entries: list[tuple[str, str, Style]] = [
            ("Intro", "● ON" if cfg["introEnabled"] else "○ OFF", Palette.PANEL_GREEN if cfg["introEnabled"] else Palette.PANEL_MUTED),
            ("Theme", str(cfg["theme"]).upper(), Palette.PANEL),
            ("Skip", "● ON" if cfg["allowSkip"] else "○ OFF", Palette.PANEL_GREEN if cfg["allowSkip"] else Palette.PANEL_MUTED),
            ("Avatar", avatar_name, avatar_style),
            ("User", user_short, Palette.PANEL),
            ("DM", dm_short, Palette.PANEL_GREEN if self.system_status.get("greetdEnabled") else Palette.PANEL_BLUE),
            ("Pacing", str(cfg["pacing"]).upper(), Palette.PANEL_SECONDARY),
            ("Exit", str(cfg["exitEffect"]).upper(), Palette.PANEL_SECONDARY),
            ("Filter", str(cfg["avatar"]["filterPreset"]), Palette.PANEL_SECONDARY),
            ("GPU", str(sys_cfg.get("gpu") or "—"), Palette.PANEL_SECONDARY),
            ("RAM", str(sys_cfg.get("ram") or "—"), Palette.PANEL_SECONDARY),
            ("Res", str(sys_cfg.get("resolution") or "—"), Palette.PANEL_SECONDARY),
        ]

        avail = max(0, h - 2)
        key_col = 8
        val_x = x + 2 + key_col
        val_w = max(1, w - 4 - key_col)
        for i in range(min(avail, len(entries))):
            ry = y + 1 + i
            label, val, st = entries[i]
            buf.put_text(x + 2, ry, label, Palette.PANEL_MUTED, max_width=key_col - 1)
            buf.put_text(val_x, ry, val, st, max_width=val_w, align="right")

    def _render_right_panel(self, buf: ScreenBuffer, x: int, y: int, w: int, h: int) -> None:
        self._content_rect = (x, y, w, h)
        sec = SECTIONS[self.section_idx]
        items = self._items_for_section(self.section_idx)
        content_focused = self.focus_pane == "content" and self.modal is None

        # Inner layout:
        # top border (1)
        # row y+1: Chinese section title banner
        # row y+2: hairline divider
        # viewport rows
        # row y+h-4: hairline divider
        # row y+h-3: EN hint
        # row y+h-2: CN hint
        # bottom border (1)
        show_banner = h >= 12
        show_hint = h >= 10
        top_overhead = 2 if show_banner else 0
        bottom_overhead = 3 if show_hint else 0
        viewport_y = y + 1 + top_overhead
        viewport_h = max(2, h - 2 - top_overhead - bottom_overhead)

        # Each setting item takes 2 lines + 1 divider between items => stride 3, last item has no divider
        max_visible = max(1, (viewport_h + 1) // 3)
        self._last_viewport_rows = max_visible

        cursor = max(0, min(self.row_cursor[self.section_idx], max(0, len(items) - 1)))
        self.row_cursor[self.section_idx] = cursor
        scroll = self.row_scroll[self.section_idx]
        if cursor < scroll:
            scroll = cursor
        elif cursor >= scroll + max_visible:
            scroll = cursor - max_visible + 1
        max_scroll = max(0, len(items) - max_visible)
        scroll = max(0, min(scroll, max_scroll))
        self.row_scroll[self.section_idx] = scroll

        end_idx = min(len(items), scroll + max_visible)
        range_label = f" {scroll + 1}-{end_idx}/{len(items)} " if items else " 0/0 "

        buf.draw_box(
            x,
            y,
            w,
            h,
            title_spans=[
                ("[2]", Palette.TITLE_NUM_ON if content_focused else Palette.TITLE_NUM_OFF),
                (f" {sec.title_en.upper()} ", Palette.TITLE_TEXT_ON if content_focused else Palette.TITLE_TEXT_OFF),
            ],
            right_title_spans=[(range_label, Palette.PANEL_MUTED)],
            border_style=Palette.BORDER_ON if content_focused else Palette.BORDER_OFF,
            fill_style=Palette.PANEL,
        )

        inner_w = max(1, w - 2)
        if show_banner:
            banner_right = "MODIFIED ●" if self.dirty else f"SECTION {sec.number}/5"
            banner_right_st = Palette.PANEL_ACCENT_SOFT if self.dirty else Palette.PANEL_MUTED
            br_w = display_width(banner_right)
            buf.put_text(x + 2, y + 1, sec.title_cn, Palette.PANEL_SECONDARY, max_width=max(1, w - 5 - br_w))
            if br_w < w - 6:
                buf.put_text(x + w - 2 - br_w, y + 1, banner_right, banner_right_st, max_width=br_w)
            buf.hline(x + 1, y + 2, inner_w, "─", Palette.PANEL_DIVIDER)

        if sec.key == "appearance" and inner_w >= 72 and viewport_h >= 18 and len(items) <= max_visible:
            self._render_appearance_side_by_side(
                buf, x, y, w, h, items, cursor, viewport_y, viewport_h, show_banner, show_hint
            )
            if show_hint and items:
                active = items[cursor]
                buf.hline(x + 1, y + h - 4, inner_w, "─", Palette.PANEL_DIVIDER)
                # Keep bottom junction crisp after hline redraw
                settings_w = self._appearance_settings_width(inner_w, viewport_h)
                buf.put_cell(x + 1 + settings_w, y + h - 4, "┴", Palette.PANEL_DIVIDER)
                buf.put_text(x + 2, y + h - 3, active.hint_en, Palette.PANEL_SECONDARY, max_width=max(1, w - 4))
                buf.put_text(x + 2, y + h - 2, active.hint_cn, Palette.PANEL_MUTED, max_width=max(1, w - 4))
            return

        # Dynamic left/right column split inside panel (leave room for both EN titles and values)
        usable = max(10, w - 6)  # 1 border + 1 pad left, 1 pad + 1 border right, plus 2 gap
        val_col_w = max(16, min(usable - 22, int(usable * 0.52)))
        if usable < 46:
            val_col_w = max(14, usable - 22)
        if usable < 38:
            val_col_w = max(12, usable // 2)
        label_col_w = max(10, usable - val_col_w - 2)
        label_x = x + 3
        val_x = x + w - 2 - val_col_w

        ry = viewport_y
        for idx in range(scroll, end_idx):
            item = items[idx]
            selected = idx == cursor
            row_bg = Palette.ACTIVE if selected else Palette.PANEL
            if selected:
                buf.fill_rect(x + 1, ry, inner_w, 2, " ", row_bg)
                buf.put_cell(x + 1, ry, "▎", Palette.ACTIVE_BAR)
                buf.put_cell(x + 1, ry + 1, "▎", Palette.ACTIVE_BAR)
                l1_st = Palette.ACTIVE_BOLD
                l2_st = Palette.ACTIVE_SECONDARY
                v1_st = item.val_focus_style
                v2_st = Palette.ACTIVE_SECONDARY
            else:
                l1_st = Palette.PANEL_BOLD if item.kind != "readonly" else Palette.PANEL
                l2_st = Palette.PANEL_SECONDARY
                v1_st = item.val_style
                v2_st = Palette.PANEL_MUTED

            buf.put_text(label_x, ry, item.label_en, l1_st, max_width=label_col_w)
            buf.put_text(label_x, ry + 1, item.label_cn, l2_st, max_width=label_col_w)

            # Style ‹ › chevrons in orange for cycle rows
            if item.kind == "cycle" and item.val_en.startswith("‹ ") and item.val_en.endswith(" ›"):
                core = item.val_en[2:-2]
                core_budget = max(1, val_col_w - 4)
                clipped = truncate_to_width(core, core_budget)
                ch_st = Palette.ACTIVE_ACCENT if selected else Palette.PANEL_ACCENT_SOFT
                total_w = display_width(clipped) + 4
                sx = val_x + max(0, val_col_w - total_w)
                buf.put_spans(sx, ry, [("‹ ", ch_st), (clipped, v1_st), (" ›", ch_st)], max_width=val_col_w)
            else:
                buf.put_text(val_x, ry, item.val_en, v1_st, max_width=val_col_w, align="right")

            buf.put_text(val_x, ry + 1, item.val_cn, v2_st, max_width=val_col_w, align="right")
            self._hit_rects.append(HitRect(x + 1, ry, inner_w, 2, "item", idx))

            ry += 2
            if idx < end_idx - 1 and ry < viewport_y + viewport_h:
                buf.hline(x + 2, ry, max(1, w - 4), "─", Palette.PANEL_DIVIDER)
                ry += 1

        if len(items) > max_visible:
            buf.draw_scrollbar(
                x + w - 1,
                viewport_y,
                viewport_h,
                len(items),
                max_visible,
                scroll,
            )

        if sec.key == "appearance" and scroll == 0 and end_idx == len(items):
            rem_y = ry
            rem_h = (viewport_y + viewport_h) - rem_y
            if rem_h >= 6:
                self._render_avatar_preview(buf, x, rem_y, w, rem_h)

        if show_hint and items:
            active = items[cursor]
            buf.hline(x + 1, y + h - 4, inner_w, "─", Palette.PANEL_DIVIDER)
            buf.put_text(x + 2, y + h - 3, active.hint_en, Palette.PANEL_SECONDARY, max_width=max(1, w - 4))
            buf.put_text(x + 2, y + h - 2, active.hint_cn, Palette.PANEL_MUTED, max_width=max(1, w - 4))

    def _appearance_settings_width(self, inner_w: int, viewport_h: int) -> int:
        min_settings_w = 43
        max_settings_w = 54
        avail_preview_h = max(6, viewport_h - 4)
        height_rows = max(4, avail_preview_h - 2)
        ideal_preview_col_w = int(round(height_rows * self.cell_aspect)) + 4
        preview_col_w = min(ideal_preview_col_w, inner_w - min_settings_w - 1)
        settings_w = inner_w - 1 - preview_col_w
        if settings_w > max_settings_w:
            settings_w = max_settings_w
        return max(min_settings_w, min(settings_w, inner_w - 12))

    def _put_centered_spans(
        self,
        buf: ScreenBuffer,
        x: int,
        y: int,
        width: int,
        spans: list[tuple[str, Style]],
    ) -> None:
        if width <= 0:
            return
        total_w = sum(display_width(sanitize_line(t)) for t, _ in spans)
        if total_w >= width:
            buf.put_spans(x, y, spans, max_width=width)
        else:
            sx = x + (width - total_w) // 2
            buf.put_spans(sx, y, spans, max_width=width - (sx - x))

    def _load_preview_grid(self, inner_cols: int, inner_rows: int) -> tuple[str, str, tui_image.QuadrantGrid | None, tui_image.AvatarMeta]:
        cfg = self.config
        avatar_raw = str(cfg.get("avatarPath") or cfg["avatar"]["src"]).strip()
        filter_preset = str(cfg["avatar"]["filterPreset"])
        effective_filter = "raw" if self.avatar_preview_raw else filter_preset
        if not avatar_raw:
            return "", filter_preset, None, tui_image.AvatarMeta()
        alt_root = self.config_path.parent if self.config_path.parent != PROJECT_ROOT else None
        grid, meta = tui_image.load_avatar_grid(
            avatar_raw,
            inner_cols,
            inner_rows,
            effective_filter,
            project_root=PROJECT_ROOT,
            alt_root=alt_root,
        )
        return avatar_raw, filter_preset, grid, meta

    def _render_appearance_side_by_side(
        self,
        buf: ScreenBuffer,
        x: int,
        y: int,
        w: int,
        h: int,
        items: list[SettingItem],
        cursor: int,
        viewport_y: int,
        viewport_h: int,
        show_banner: bool,
        show_hint: bool,
    ) -> None:
        inner_w = max(1, w - 2)
        settings_w = self._appearance_settings_width(inner_w, viewport_h)
        div_x = x + 1 + settings_w
        preview_x = div_x + 1
        preview_col_w = inner_w - 1 - settings_w

        # Vertical hairline separating settings column and large preview column
        buf.vline(div_x, viewport_y, viewport_h, "│", Palette.PANEL_DIVIDER)
        if show_banner:
            buf.put_cell(div_x, y + 2, "┬", Palette.PANEL_DIVIDER)

        # ── Left Settings Column ──
        label_x = x + 3
        val_right_x = x + settings_w  # exclusive (leaves 1 space before divider)
        usable_text = max(16, val_right_x - label_x)
        base_val_w = max(16, min(22, int(usable_text * 0.48)))

        ry = viewport_y
        for idx, item in enumerate(items):
            selected = idx == cursor
            row_bg = Palette.ACTIVE if selected else Palette.PANEL
            if selected:
                buf.fill_rect(x + 1, ry, settings_w, 2, " ", row_bg)
                buf.put_cell(x + 1, ry, "▎", Palette.ACTIVE_BAR)
                buf.put_cell(x + 1, ry + 1, "▎", Palette.ACTIVE_BAR)
                l1_st = Palette.ACTIVE_BOLD
                l2_st = Palette.ACTIVE_SECONDARY
                v1_st = item.val_focus_style
                v2_st = Palette.ACTIVE_SECONDARY
            else:
                l1_st = Palette.PANEL_BOLD if item.kind != "readonly" else Palette.PANEL
                l2_st = Palette.PANEL_SECONDARY
                v1_st = item.val_style
                v2_st = Palette.PANEL_MUTED

            l1_need = display_width(item.label_en)
            v1_need = display_width(item.val_en)
            if l1_need + 2 + v1_need <= usable_text:
                v1_w = max(v1_need, min(base_val_w, usable_text - l1_need - 2))
                l1_w = max(8, usable_text - v1_w - 2)
            else:
                v1_w = min(base_val_w, max(12, usable_text - 14))
                l1_w = max(8, usable_text - v1_w - 2)

            l2_need = display_width(item.label_cn)
            v2_need = display_width(item.val_cn)
            if l2_need + 2 + v2_need <= usable_text:
                v2_w = max(v2_need, min(base_val_w, usable_text - l2_need - 2))
                l2_w = max(8, usable_text - v2_w - 2)
            else:
                v2_w = min(base_val_w, max(12, usable_text - 14))
                l2_w = max(8, usable_text - v2_w - 2)

            buf.put_text(label_x, ry, item.label_en, l1_st, max_width=l1_w)
            buf.put_text(label_x, ry + 1, item.label_cn, l2_st, max_width=l2_w)

            val_x1 = val_right_x - v1_w
            if item.kind == "cycle" and item.val_en.startswith("‹ ") and item.val_en.endswith(" ›"):
                core = item.val_en[2:-2]
                clipped = truncate_to_width(core, max(1, v1_w - 4))
                ch_st = Palette.ACTIVE_ACCENT if selected else Palette.PANEL_ACCENT_SOFT
                total_w = display_width(clipped) + 4
                sx = val_x1 + max(0, v1_w - total_w)
                buf.put_spans(sx, ry, [("‹ ", ch_st), (clipped, v1_st), (" ›", ch_st)], max_width=v1_w)
            else:
                buf.put_text(val_x1, ry, item.val_en, v1_st, max_width=v1_w, align="right")

            buf.put_text(val_right_x - v2_w, ry + 1, item.val_cn, v2_st, max_width=v2_w, align="right")
            self._hit_rects.append(HitRect(x + 1, ry, settings_w, 2, "item", idx))

            ry += 2
            if idx < len(items) - 1 and ry < viewport_y + viewport_h:
                buf.hline(x + 2, ry, max(1, settings_w - 2), "─", Palette.PANEL_DIVIDER)
                ry += 1

        left_rem_h = (viewport_y + viewport_h) - ry
        if left_rem_h >= 6:
            buf.hline(x + 2, ry, max(1, settings_w - 2), "─", Palette.PANEL_DIVIDER)
            tip_y = ry + 1 + max(0, (left_rem_h - 6) // 2)
            tip_w = max(12, usable_text)
            buf.put_text(label_x, tip_y, "Preview Controls", Palette.PANEL_BOLD, max_width=tip_w)
            buf.put_text(label_x, tip_y + 1, "预览快捷键说明", Palette.PANEL_SECONDARY, max_width=tip_w)
            buf.put_spans(
                label_x,
                tip_y + 2,
                [
                    ("[v]", Palette.PANEL_ACCENT),
                    (" Raw / Filter  ", Palette.PANEL_SECONDARY),
                    ("[z]", Palette.PANEL_ACCENT),
                    (" Zoom", Palette.PANEL_SECONDARY),
                ],
                max_width=tip_w,
            )
            buf.put_text(label_x, tip_y + 3, "按 v 原图/滤镜 · z 放大", Palette.PANEL_MUTED, max_width=tip_w)

        # ── Right Large Square Avatar Preview Column ──
        avail_preview_w = max(8, preview_col_w - 2)
        avail_preview_h = max(6, viewport_h - 4)  # reserve 4 lines below frame
        inner_cols, inner_rows = _fit_square_cells(
            avail_preview_w - 2,
            avail_preview_h - 2,
            self.cell_aspect,
        )
        outer_w = inner_cols + 2
        outer_h = inner_rows + 2
        block_h = outer_h + 4
        frame_x = preview_x + (preview_col_w - outer_w) // 2
        frame_y = viewport_y + max(0, (viewport_h - block_h) // 2)

        avatar_raw, filter_preset, grid, meta = self._load_preview_grid(inner_cols, inner_rows)
        filter_en, _ = _option_meta(FILTER_OPTIONS, filter_preset)

        if grid is not None:
            buf.draw_box(
                frame_x,
                frame_y,
                outer_w,
                outer_h,
                border_style=Style(fg=tui_image.WIREFRAME_BORDER_HEX, bg=Palette.PANEL_BG),
                fill_style=Style(fg=Palette.TEXT_PRIMARY, bg=tui_image.CANVAS_BG_HEX),
                rounded=True,
            )
            tui_image.draw_avatar_bitmap(buf, frame_x + 1, frame_y + 1, inner_cols, inner_rows, grid)
        else:
            tui_image.draw_empty_avatar_wireframe(buf, frame_x, frame_y, outer_w, outer_h, outer_bg=Palette.PANEL_BG)

        self._hit_rects.append(HitRect(frame_x, frame_y, outer_w, outer_h, "zoom_preview", None))

        # 4 clean centered metadata lines beneath the frame
        meta_x = preview_x + 1
        meta_w = max(10, preview_col_w - 2)
        meta_y = frame_y + outer_h

        if not avatar_raw:
            meta_lines: list[list[tuple[str, Style]]] = [
                [("Empty Slot", Palette.PANEL_MUTED)],
                [("头像位置留空", Palette.PANEL_SECONDARY)],
                [("Select Avatar Image", Palette.PANEL_ACCENT_SOFT)],
                [("[z]", Palette.PANEL_ACCENT), (" Zoom · ", Palette.PANEL_MUTED), ("按 Enter 导入", Palette.PANEL_MUTED)],
            ]
        elif grid is None:
            fname = truncate_to_width(Path(avatar_raw).name, max(6, meta_w - 10))
            err_en = truncate_to_width(meta.error or "Unreadable image", meta_w)
            meta_lines = [
                [(fname, Palette.PANEL_BOLD), (" · ● Error", Palette.PANEL_RED)],
                [("图片无法读取，已回退为空白线框", Palette.PANEL_RED)],
                [(err_en, Palette.PANEL_SECONDARY)],
                [("[z]", Palette.PANEL_ACCENT), (" Zoom", Palette.PANEL_SECONDARY)],
            ]
        else:
            dims = f" · {meta.width}×{meta.height}"
            fname = truncate_to_width(Path(avatar_raw).name, max(6, meta_w - display_width(dims)))
            mode_line = (
                [("Original Image", Palette.PANEL_BLUE)]
                if self.avatar_preview_raw
                else [("Filter: ", Palette.PANEL_SECONDARY), (filter_en, Palette.PANEL_ACCENT_SOFT)]
            )
            toggle_lbl = " Filter  " if self.avatar_preview_raw else " Raw  "
            meta_lines = [
                [(fname, Palette.PANEL_BOLD), (dims, Palette.PANEL_SECONDARY)],
                mode_line,
                [("[v]", Palette.PANEL_ACCENT), (toggle_lbl, Palette.PANEL_SECONDARY), ("[z]", Palette.PANEL_ACCENT), (" Zoom", Palette.PANEL_SECONDARY)],
                [(f"{meta.fmt} · {_format_size_kb(meta.size_bytes)} · 1:1", Palette.PANEL_MUTED)],
            ]

        for i, spans in enumerate(meta_lines):
            if meta_y + i >= viewport_y + viewport_h:
                break
            self._put_centered_spans(buf, meta_x, meta_y + i, meta_w, spans)

    def _render_avatar_preview(self, buf: ScreenBuffer, panel_x: int, top_y: int, panel_w: int, rem_h: int) -> None:
        inner_w = max(1, panel_w - 2)
        buf.hline(panel_x + 1, top_y, inner_w, "─", Palette.PANEL_DIVIDER)

        area_y = top_y + 1
        area_h = rem_h - 1
        if area_h < 5:
            return

        # Keep physical 1:1 square using live terminal cell aspect ratio (2x2 quadrants per cell)
        max_outer_w = max(8, panel_w - 24)
        inner_cols, inner_rows = _fit_square_cells(
            max_outer_w - 2,
            min(area_h - 2, 10),
            self.cell_aspect,
            min_rows=3,
        )
        outer_w = inner_cols + 2
        outer_h = inner_rows + 2

        frame_x = panel_x + 3
        frame_y = area_y + max(0, (area_h - outer_h) // 2)
        meta_x = frame_x + outer_w + 3
        meta_w = (panel_x + panel_w - 2) - meta_x
        if inner_rows < 3 or meta_w < 14:
            return

        avatar_raw, filter_preset, grid, meta = self._load_preview_grid(inner_cols, inner_rows)
        filter_en, _ = _option_meta(FILTER_OPTIONS, filter_preset)

        if grid is not None:
            buf.draw_box(
                frame_x,
                frame_y,
                outer_w,
                outer_h,
                border_style=Style(fg=tui_image.WIREFRAME_BORDER_HEX, bg=Palette.PANEL_BG),
                fill_style=Style(fg=Palette.TEXT_PRIMARY, bg=tui_image.CANVAS_BG_HEX),
                rounded=True,
            )
            tui_image.draw_avatar_bitmap(buf, frame_x + 1, frame_y + 1, inner_cols, inner_rows, grid)
        else:
            tui_image.draw_empty_avatar_wireframe(buf, frame_x, frame_y, outer_w, outer_h, outer_bg=Palette.PANEL_BG)

        self._hit_rects.append(HitRect(frame_x, frame_y, outer_w, outer_h, "zoom_preview", None))

        # Build vertical bilingual metadata lines: each entry is list of (text, style) spans
        header_en: list[tuple[str, Style]] = [("Avatar Preview", Palette.PANEL_BOLD)]
        header_cn: list[tuple[str, Style]] = [("当前头像预览", Palette.PANEL_SECONDARY)]

        if not avatar_raw:
            status_en: list[tuple[str, Style]] = [("Empty Slot", Palette.PANEL_MUTED)]
            status_cn: list[tuple[str, Style]] = [("头像位置留空", Palette.PANEL_SECONDARY)]
            detail_en: list[tuple[str, Style]] = [("Pure wireframe in boot screen", Palette.PANEL_SECONDARY)]
            detail_cn: list[tuple[str, Style]] = [("开机画面显示纯空白线框", Palette.PANEL_MUTED)]
            hint_en: list[tuple[str, Style]] = [("Select Avatar Image above", Palette.PANEL_ACCENT_SOFT)]
            hint_cn: list[tuple[str, Style]] = [("在上方「登录头像图片」按 Enter 导入", Palette.PANEL_MUTED)]
            if area_h >= 10:
                lines: list[list[tuple[str, Style]] | None] = [
                    header_en, header_cn, None,
                    status_en, status_cn,
                    detail_en, detail_cn,
                    hint_en, hint_cn,
                ]
            elif area_h >= 8:
                lines = [
                    header_en, header_cn,
                    status_en, status_cn,
                    detail_en, detail_cn,
                    hint_en, hint_cn,
                ]
            elif area_h >= 6:
                lines = [
                    header_en, header_cn,
                    [("Empty Slot · Pure wireframe", Palette.PANEL_MUTED)],
                    [("头像留空 · 纯空白线框", Palette.PANEL_SECONDARY)],
                    hint_en, hint_cn,
                ]
            else:
                lines = [header_en, header_cn, status_en, status_cn, hint_en]
        elif grid is None:
            fname = truncate_to_width(Path(avatar_raw).name, max(6, meta_w - 10))
            err_en = truncate_to_width(meta.error or "Unreadable image", meta_w)
            status_en = [(fname, Palette.PANEL_BOLD), ("  ● Error", Palette.PANEL_RED)]
            status_cn = [("图片无法读取，已回退为空白线框", Palette.PANEL_RED)]
            detail_en = [(err_en, Palette.PANEL_SECONDARY)]
            detail_cn = [("请重新导入 PNG / JPG / WebP 图片", Palette.PANEL_MUTED)]
            if area_h >= 8:
                lines = [header_en, header_cn, None, status_en, status_cn, detail_en, detail_cn]
            elif area_h >= 6:
                lines = [header_en, header_cn, status_en, status_cn, detail_en, detail_cn]
            else:
                lines = [header_en, header_cn, status_en, status_cn, detail_en]
        else:
            fname = truncate_to_width(Path(avatar_raw).name, max(6, meta_w - 11))
            status_en = [(fname, Palette.PANEL_BOLD), ("  ● Loaded", Palette.PANEL_GREEN)]
            status_cn = [("已加载", Palette.PANEL_GREEN)]
            size_str = _format_size_kb(meta.size_bytes)
            res_str = f"{meta.width} × {meta.height} · {meta.fmt} · {size_str}"
            detail_en = [(res_str, Palette.PANEL_SECONDARY)]
            detail_cn = [("真彩四象限 1:1 · [z] 放大", Palette.PANEL_MUTED)]
            if self.avatar_preview_raw:
                mode_en: list[tuple[str, Style]] = [("Original Image", Palette.PANEL_BLUE)]
                mode_cn: list[tuple[str, Style]] = [("原图预览 · 按 v 切换滤镜", Palette.PANEL_MUTED)]
            else:
                mode_en = [("Filter: ", Palette.PANEL_SECONDARY), (filter_en, Palette.PANEL_ACCENT_SOFT)]
                mode_cn = [("滤镜预览 · 按 v 切换原图", Palette.PANEL_MUTED)]

            if area_h >= 10:
                lines = [
                    header_en, header_cn, None,
                    status_en, status_cn,
                    detail_en, detail_cn,
                    mode_en, mode_cn,
                ]
            elif area_h >= 8:
                lines = [
                    header_en, header_cn,
                    status_en, status_cn,
                    detail_en, detail_cn,
                    mode_en, mode_cn,
                ]
            elif area_h >= 6:
                lines = [
                    header_en, header_cn,
                    status_en,
                    detail_en,
                    mode_en, mode_cn,
                ]
            else:
                lines = [header_en, header_cn, status_en, detail_en, mode_en]

        start_y = area_y + max(0, (area_h - len(lines)) // 2)
        for i, entry in enumerate(lines):
            if start_y + i >= area_y + area_h:
                break
            if entry is None:
                continue
            buf.put_spans(meta_x, start_y + i, entry, max_width=meta_w)

    def _render_footer(self, buf: ScreenBuffer, x: int, y: int, cols: int) -> None:
        # Row 0: bracketed hotkeys (3 responsive tiers so [q] Quit never clips)
        if cols >= 114:
            hints: list[tuple[str, str]] = [
                ("[1-5]", " Section"),
                ("[↑↓]", " Move"),
                ("[←→/Space]", " Change"),
                ("[p]", " Preview"),
                ("[P]", " Fullscreen"),
                ("[s]", " Save"),
                ("[a]", " Apply"),
                ("[r]", " Rescan"),
                ("[q]", " Quit"),
            ]
            sep = "  "
        elif cols >= 94:
            hints = [
                ("[1-5]", " Sec"),
                ("[↑↓]", " Move"),
                ("[←→/Spc]", " Change"),
                ("[p]", " Prev"),
                ("[P]", " Full"),
                ("[s]", " Save"),
                ("[a]", " Apply"),
                ("[r]", " Scan"),
                ("[q]", " Quit"),
            ]
            sep = " "
        else:
            hints = [
                ("[1-5]", "Sec"),
                ("[↑↓]", "Nav"),
                ("[←→]", "Edit"),
                ("[p/P]", "Prev"),
                ("[s]", "Save"),
                ("[a]", "Apply"),
                ("[r]", "Scan"),
                ("[q]", "Quit"),
            ]
            sep = " "
        spans: list[tuple[str, Style]] = [(" ", Palette.CANVAS)]
        for idx, (key, lbl) in enumerate(hints):
            spans.append((key, Palette.CANVAS_KEY))
            spans.append((lbl, Palette.CANVAS_KEY_LABEL))
            if idx < len(hints) - 1:
                spans.append((sep, Palette.CANVAS))
        buf.put_spans(x, y, spans, max_width=cols)

        # Row 1: status message or idle config path
        now = time.monotonic()
        if self.toast_msg and now < self.toast_until:
            tone_style = {
                "green": Palette.CANVAS_GREEN,
                "accent": Palette.CANVAS_ACCENT,
                "red": Palette.CANVAS_RED,
            }.get(self.toast_tone, Palette.CANVAS_BLUE)
            buf.put_spans(
                x + 1,
                y + 1,
                [("● ", tone_style), (self.toast_msg, Palette.CANVAS)],
                max_width=cols - 2,
            )
        else:
            self.toast_msg = ""
            cfg_disp = _format_config_display(self.config_path)
            if self.dirty:
                st_dot, st_lbl, st_style = "● ", "Unsaved changes · press s to save", Palette.CANVAS_ACCENT
            else:
                st_dot, st_lbl, st_style = "● ", "Ready", Palette.CANVAS_GREEN
            right_info = f"config: {cfg_disp}"
            rw = display_width(right_info)
            buf.put_spans(x + 1, y + 1, [(st_dot, st_style), (st_lbl, Palette.CANVAS_MUTED)], max_width=max(8, cols - rw - 4))
            if rw < cols - 12:
                buf.put_text(cols - rw - 1, y + 1, right_info, Palette.CANVAS_MUTED, max_width=rw)

    # ── Modal Rendering ─────────────────────────────────────────────────────

    def _render_modal(self, buf: ScreenBuffer) -> None:
        modal = self.modal
        if isinstance(modal, TextModal):
            self._render_text_modal(buf, modal)
        elif isinstance(modal, NoticeModal):
            self._render_notice_modal(buf, modal)
        elif isinstance(modal, FilePickerModal):
            self._render_file_picker_modal(buf, modal)
        elif isinstance(modal, ZoomPreviewModal):
            self._render_zoom_modal(buf, modal)

    def _render_zoom_modal(self, buf: ScreenBuffer, _modal: ZoomPreviewModal) -> None:
        mw = max(28, min(buf.width - 4, int(round(buf.width * 0.88))))
        margin_y = 2 if buf.height >= 26 else 1
        mh = max(14, min(buf.height - (margin_y * 2), int(round(buf.height * 0.90))))
        mx = (buf.width - mw) // 2
        my = max(margin_y, (buf.height - mh) // 2)
        if my + mh > buf.height - margin_y:
            my = max(margin_y, buf.height - mh - margin_y)
        inner_w = max(1, mw - 4)

        area_y = my + 1
        area_h = max(4, mh - 4)  # top border, divider, footer bar, bottom border
        area_w = max(6, mw - 4)

        # Peek empty status before picking frame size so empty state reserves 2 label lines below wireframe
        avatar_raw_peek = str(self.config.get("avatarPath") or self.config["avatar"]["src"]).strip()
        meta_reserve = 2 if not avatar_raw_peek else 0
        avail_h = max(4, area_h - meta_reserve)
        inner_cols, inner_rows = _fit_square_cells(
            area_w - 2,
            min(avail_h - 2, 32),
            self.cell_aspect,
            min_rows=5,
        )
        outer_w = inner_cols + 2
        outer_h = inner_rows + 2

        avatar_raw, filter_preset, grid, meta = self._load_preview_grid(inner_cols, inner_rows)
        filter_en, _ = _option_meta(FILTER_OPTIONS, filter_preset)

        if not avatar_raw:
            right_label = " Empty Slot "
        elif grid is None:
            right_label = f" {Path(avatar_raw).name} · Error "
        else:
            right_label = f" {Path(avatar_raw).name} · {meta.fmt} · {_format_size_kb(meta.size_bytes)} · 1:1 "

        buf.draw_box(
            mx,
            my,
            mw,
            mh,
            title_spans=[("[ZOOM]", Palette.TITLE_NUM_ON), (" AVATAR PREVIEW ", Palette.TITLE_TEXT_ON)],
            right_title_spans=[(right_label, Palette.PANEL_MUTED)],
            border_style=Palette.BORDER_ON,
            fill_style=Palette.PANEL,
        )

        block_h = outer_h + meta_reserve
        frame_x = mx + (mw - outer_w) // 2
        frame_y = area_y + max(0, (area_h - block_h) // 2)

        if grid is not None:
            buf.draw_box(
                frame_x,
                frame_y,
                outer_w,
                outer_h,
                border_style=Style(fg=tui_image.WIREFRAME_BORDER_HEX, bg=Palette.PANEL_BG),
                fill_style=Style(fg=Palette.TEXT_PRIMARY, bg=tui_image.CANVAS_BG_HEX),
                rounded=True,
            )
            tui_image.draw_avatar_bitmap(buf, frame_x + 1, frame_y + 1, inner_cols, inner_rows, grid)
        else:
            tui_image.draw_empty_avatar_wireframe(buf, frame_x, frame_y, outer_w, outer_h, outer_bg=Palette.PANEL_BG)
            if not avatar_raw and frame_y + outer_h + 1 < my + mh - 3:
                buf.put_text(mx + 2, frame_y + outer_h, "Empty Slot", Palette.PANEL_MUTED, max_width=inner_w, align="center")
                buf.put_text(mx + 2, frame_y + outer_h + 1, "头像位置留空", Palette.PANEL_SECONDARY, max_width=inner_w, align="center")

        buf.hline(mx + 1, my + mh - 3, mw - 2, "─", Palette.PANEL_DIVIDER)
        if not avatar_raw:
            mode_spans: list[tuple[str, Style]] = [("No image loaded", Palette.PANEL_MUTED)]
        elif grid is None:
            mode_spans = [(truncate_to_width(meta.error or "Unreadable image", max(10, inner_w - 30)), Palette.PANEL_RED)]
        elif self.avatar_preview_raw:
            mode_spans = [("Original Image", Palette.PANEL_BLUE)]
        else:
            mode_spans = [("Filter: ", Palette.PANEL_SECONDARY), (filter_en, Palette.PANEL_ACCENT_SOFT)]

        mode_w = sum(display_width(t) for t, _ in mode_spans)
        left_spans: list[tuple[str, Style]] = [
            ("[v]", Palette.PANEL_ACCENT),
            (" Filter/Original  ", Palette.PANEL_SECONDARY),
            ("[z/Esc]", Palette.PANEL_ACCENT),
            (" Close", Palette.PANEL_SECONDARY),
        ]
        buf.put_spans(mx + 2, my + mh - 2, left_spans, max_width=max(1, inner_w - mode_w - 2))
        if mode_w < inner_w - 24:
            buf.put_spans(mx + mw - 2 - mode_w, my + mh - 2, mode_spans, max_width=mode_w)

    def _render_text_modal(self, buf: ScreenBuffer, modal: TextModal) -> None:
        mw = min(buf.width - 4, 64)
        mh = 11
        mx = (buf.width - mw) // 2
        my = max(1, (buf.height - mh) // 2)
        buf.draw_box(
            mx,
            my,
            mw,
            mh,
            title_spans=[("[EDIT]", Palette.TITLE_NUM_ON), (f" {modal.title_en.upper()} ", Palette.TITLE_TEXT_ON)],
            border_style=Palette.BORDER_ON,
            fill_style=Palette.PANEL,
        )
        inner_w = max(1, mw - 4)
        buf.put_text(mx + 2, my + 1, modal.title_cn, Palette.PANEL_SECONDARY, max_width=inner_w)
        buf.hline(mx + 1, my + 2, mw - 2, "─", Palette.PANEL_DIVIDER)

        # Input field box
        field_y = my + 4
        buf.fill_rect(mx + 2, field_y, inner_w, 1, " ", Palette.INPUT)
        left_part = modal.value[: modal.cursor]
        cursor_ch = modal.value[modal.cursor] if modal.cursor < len(modal.value) else " "
        right_part = modal.value[modal.cursor + 1 :] if modal.cursor < len(modal.value) else ""

        # Scroll horizontally if cursor exceeds field width
        cur_w = max(1, display_width(cursor_ch))
        budget_left = max(0, inner_w - cur_w - 1)
        while display_width(left_part) > budget_left and left_part:
            left_part = left_part[1:]
        lw = buf.put_text(mx + 2, field_y, left_part, Palette.INPUT, max_width=budget_left)
        buf.put_text(mx + 2 + lw, field_y, cursor_ch, Palette.INPUT_CURSOR, max_width=cur_w)
        rem_w = max(0, inner_w - lw - cur_w)
        if rem_w > 0 and right_part:
            buf.put_text(mx + 2 + lw + cur_w, field_y, right_part, Palette.INPUT, max_width=rem_w)

        buf.put_text(mx + 2, my + 6, modal.hint_en, Palette.PANEL_SECONDARY, max_width=inner_w)
        buf.put_text(mx + 2, my + 7, modal.hint_cn, Palette.PANEL_MUTED, max_width=inner_w)
        buf.hline(mx + 1, my + 8, mw - 2, "─", Palette.PANEL_DIVIDER)
        buf.put_spans(
            mx + 2,
            my + 9,
            [
                ("[Enter]", Palette.PANEL_ACCENT),
                (" Confirm  ", Palette.PANEL_SECONDARY),
                ("[Ctrl+U]", Palette.PANEL_ACCENT),
                (" Clear  ", Palette.PANEL_SECONDARY),
                ("[Esc]", Palette.PANEL_ACCENT),
                (" Cancel", Palette.PANEL_SECONDARY),
            ],
            max_width=inner_w,
        )

    def _render_notice_modal(self, buf: ScreenBuffer, modal: NoticeModal) -> None:
        mw = min(buf.width - 4, 72)
        inner_w = max(1, mw - 4)
        en_lines = wrap_to_width(modal.body_en, inner_w, max_lines=3)
        cn_lines = wrap_to_width(modal.body_cn, inner_w, max_lines=3)
        cmd_h = 3 if modal.command else 0
        mh = 4 + len(en_lines) + 1 + len(cn_lines) + cmd_h + 3
        mh = min(mh, buf.height - 2)
        mx = (buf.width - mw) // 2
        my = max(1, (buf.height - mh) // 2)

        border_col = {
            "red": Style(fg=Palette.RED, bg=Palette.PANEL_BG),
            "green": Style(fg=Palette.GREEN, bg=Palette.PANEL_BG),
            "blue": Style(fg=Palette.BLUE, bg=Palette.PANEL_BG),
        }.get(modal.tone, Palette.BORDER_ON)

        buf.draw_box(
            mx,
            my,
            mw,
            mh,
            title_spans=[("[!]", Palette.TITLE_NUM_ON), (f" {modal.title_en.upper()} ", Palette.TITLE_TEXT_ON)],
            border_style=border_col,
            fill_style=Palette.PANEL,
        )
        cy = my + 1
        buf.put_text(mx + 2, cy, modal.title_cn, Palette.PANEL_SECONDARY, max_width=inner_w)
        cy += 1
        buf.hline(mx + 1, cy, mw - 2, "─", Palette.PANEL_DIVIDER)
        cy += 1
        for line in en_lines:
            if cy >= my + mh - 4:
                break
            buf.put_text(mx + 2, cy, line, Palette.PANEL, max_width=inner_w)
            cy += 1
        if cy < my + mh - 4:
            cy += 1
        for line in cn_lines:
            if cy >= my + mh - 3:
                break
            buf.put_text(mx + 2, cy, line, Palette.PANEL_SECONDARY, max_width=inner_w)
            cy += 1
        if modal.command and cy + 2 < my + mh - 2:
            cy += 1
            buf.fill_rect(mx + 2, cy, inner_w, 1, " ", Palette.INPUT)
            buf.put_text(mx + 3, cy, modal.command, Palette.INPUT, max_width=max(1, inner_w - 2))
            cy += 1

        # Bottom buttons (vertical EN / CN inside each button strip)
        btn_y = my + mh - 3
        buf.hline(mx + 1, btn_y - 1, mw - 2, "─", Palette.PANEL_DIVIDER)
        bx = mx + 2
        for idx, btn in enumerate(modal.buttons):
            label_w = max(display_width(btn.label_en), display_width(btn.label_cn)) + 4
            is_sel = idx == modal.selected
            b_style = Palette.BTN_ACTIVE if is_sel else Palette.BTN_INACTIVE
            buf.fill_rect(bx, btn_y, label_w, 2, " ", b_style)
            buf.put_text(bx, btn_y, btn.label_en, b_style, max_width=label_w, align="center")
            buf.put_text(bx, btn_y + 1, btn.label_cn, b_style, max_width=label_w, align="center")
            self._hit_rects.append(HitRect(bx, btn_y, label_w, 2, "modal_btn", idx))
            bx += label_w + 2

    def _render_file_picker_modal(self, buf: ScreenBuffer, picker: FilePickerModal) -> None:
        mw = min(buf.width - 4, 84)
        mh = min(buf.height - 4, 24)
        mx = (buf.width - mw) // 2
        my = max(1, (buf.height - mh) // 2)
        inner_w = max(1, mw - 4)

        buf.draw_box(
            mx,
            my,
            mw,
            mh,
            title_spans=[("[FILES]", Palette.TITLE_NUM_ON), (" SELECT AVATAR IMAGE ", Palette.TITLE_TEXT_ON)],
            right_title_spans=[(f" {len(picker.entries)} items ", Palette.PANEL_MUTED)],
            border_style=Palette.BORDER_ON,
            fill_style=Palette.PANEL,
        )

        # Row 1: Chinese title + current path on Row 2
        buf.put_text(mx + 2, my + 1, "选择登录头像图片 (支持 PNG / JPG / WebP)", Palette.PANEL_SECONDARY, max_width=inner_w)
        if picker.path_mode:
            buf.fill_rect(mx + 2, my + 2, inner_w, 1, " ", Palette.INPUT)
            buf.put_text(mx + 2, my + 2, "path: ", Palette.PANEL_ACCENT, max_width=6)
            p_budget = max(1, inner_w - 7)
            left = picker.path_input[: picker.path_cursor]
            c_ch = picker.path_input[picker.path_cursor] if picker.path_cursor < len(picker.path_input) else " "
            right = picker.path_input[picker.path_cursor + 1 :] if picker.path_cursor < len(picker.path_input) else ""
            while display_width(left) > max(0, p_budget - 2) and left:
                left = left[1:]
            lw = buf.put_text(mx + 8, my + 2, left, Palette.INPUT, max_width=p_budget)
            buf.put_text(mx + 8 + lw, my + 2, c_ch, Palette.INPUT_CURSOR, max_width=max(1, display_width(c_ch)))
            rem = max(0, p_budget - lw - max(1, display_width(c_ch)))
            if rem > 0 and right:
                buf.put_text(mx + 8 + lw + max(1, display_width(c_ch)), my + 2, right, Palette.INPUT, max_width=rem)
        else:
            buf.put_text(mx + 2, my + 2, str(picker.current_dir), Palette.PANEL_BLUE, max_width=inner_w)
        buf.hline(mx + 1, my + 3, mw - 2, "─", Palette.PANEL_DIVIDER)

        list_y = my + 4
        list_h = max(3, mh - 7)
        self._modal_list_rect = (mx + 1, list_y, mw - 2, list_h)
        self._modal_visible_rows = list_h

        if picker.selected < picker.scroll:
            picker.scroll = picker.selected
        elif picker.selected >= picker.scroll + list_h:
            picker.scroll = picker.selected - list_h + 1
        max_scroll = max(0, len(picker.entries) - list_h)
        picker.scroll = max(0, min(picker.scroll, max_scroll))

        if picker.error_en:
            buf.put_text(mx + 2, list_y, picker.error_en, Palette.PANEL_RED, max_width=inner_w)
            buf.put_text(mx + 2, list_y + 1, picker.error_cn, Palette.PANEL_SECONDARY, max_width=inner_w)
        elif not picker.entries:
            buf.put_text(mx + 2, list_y, "No matching image files in this directory.", Palette.PANEL_MUTED, max_width=inner_w)
            buf.put_text(mx + 2, list_y + 1, "此目录下没有匹配的图片文件", Palette.PANEL_MUTED, max_width=inner_w)
        else:
            for row_i in range(list_h):
                idx = picker.scroll + row_i
                if idx >= len(picker.entries):
                    break
                entry = picker.entries[idx]
                ry = list_y + row_i
                is_sel = idx == picker.selected
                bg = Palette.ACTIVE if is_sel else Palette.PANEL
                if is_sel:
                    buf.fill_rect(mx + 1, ry, mw - 2, 1, " ", bg)
                    buf.put_cell(mx + 1, ry, "▎", Palette.ACTIVE_BAR)

                if entry.is_dir:
                    prefix = "▸ "
                    label = f"{entry.name}/" if not entry.is_parent else "../ (parent)"
                    meta = "DIR"
                    l_st = Palette.ACTIVE_BLUE if is_sel else Palette.PANEL_BLUE
                    m_st = Palette.ACTIVE_SECONDARY if is_sel else Palette.PANEL_MUTED
                else:
                    prefix = "● " if entry.supported else "○ "
                    label = entry.name
                    meta = _format_size(entry.size_bytes) if entry.supported else "svg · n/a"
                    if entry.supported:
                        l_st = Palette.ACTIVE_BOLD if is_sel else Palette.PANEL
                        m_st = Palette.ACTIVE_SECONDARY if is_sel else Palette.PANEL_MUTED
                    else:
                        l_st = Palette.ACTIVE_MUTED if is_sel else Palette.PANEL_MUTED
                        m_st = Palette.ACTIVE_MUTED if is_sel else Palette.PANEL_MUTED

                meta_w = display_width(meta)
                buf.put_spans(
                    mx + 3,
                    ry,
                    [(prefix, Palette.ACTIVE_ACCENT if is_sel else m_st), (label, l_st)],
                    max_width=max(1, mw - 6 - meta_w - 2),
                )
                buf.put_text(mx + mw - 2 - meta_w, ry, meta, m_st, max_width=meta_w, align="right")
                self._hit_rects.append(HitRect(mx + 1, ry, mw - 2, 1, "file_entry", idx))

        if len(picker.entries) > list_h:
            buf.draw_scrollbar(mx + mw - 1, list_y, list_h, len(picker.entries), list_h, picker.scroll)

        buf.hline(mx + 1, my + mh - 3, mw - 2, "─", Palette.PANEL_DIVIDER)
        buf.put_spans(
            mx + 2,
            my + mh - 2,
            [
                ("[Enter]", Palette.PANEL_ACCENT),
                (" Open/Pick  ", Palette.PANEL_SECONDARY),
                ("[BS]", Palette.PANEL_ACCENT),
                (" Up  ", Palette.PANEL_SECONDARY),
                ("[/]", Palette.PANEL_ACCENT),
                (" Path  ", Palette.PANEL_SECONDARY),
                ("[g]", Palette.PANEL_ACCENT),
                (" Zenity  ", Palette.PANEL_SECONDARY),
                ("[.]", Palette.PANEL_ACCENT),
                (" Dot  ", Palette.PANEL_SECONDARY),
                ("[Esc]", Palette.PANEL_ACCENT),
                (" Cancel", Palette.PANEL_SECONDARY),
            ],
            max_width=inner_w,
        )

    # ── Event Handling ──────────────────────────────────────────────────────

    def handle_event(self, ev: InputEvent) -> None:
        if ev.kind == "resize":
            return
        if ev.kind == "key" and ev.key == "CTRL_C":
            self._should_quit = True
            return

        if self.modal is not None:
            if isinstance(self.modal, TextModal):
                self._handle_text_modal(self.modal, ev)
            elif isinstance(self.modal, NoticeModal):
                self._handle_notice_modal(self.modal, ev)
            elif isinstance(self.modal, FilePickerModal):
                self._handle_file_picker(self.modal, ev)
            elif isinstance(self.modal, ZoomPreviewModal):
                self._handle_zoom_modal(self.modal, ev)
            return

        if ev.kind == "mouse_click":
            self._handle_mouse_click(ev.x, ev.y)
            return
        if ev.kind == "mouse_wheel":
            self._handle_mouse_wheel(ev.x, ev.y, ev.delta)
            return

        if ev.kind == "text":
            ch = ev.text
            if ch in "12345":
                self.section_idx = int(ch) - 1
                self.focus_pane = "content"
            elif ch == "j":
                self._move_cursor(1)
            elif ch == "k":
                self._move_cursor(-1)
            elif ch == "h":
                self._cycle_current(-1)
            elif ch == "l":
                self._cycle_current(1)
            elif ch == " ":
                self._cycle_current(1)
            elif ch == "p":
                self._launch_preview(False)
            elif ch == "P":
                self._launch_preview(True)
            elif ch == "s":
                self.save_config(silent=False)
            elif ch == "a":
                self.request_apply_sync()
            elif ch == "r":
                self._contextual_rescan()
            elif ch == "v" and SECTIONS[self.section_idx].key == "appearance":
                self._toggle_avatar_raw()
            elif ch in ("z", "Z") and SECTIONS[self.section_idx].key == "appearance":
                self._open_zoom_preview()
            elif ch == "q":
                self._request_quit()
            return

        if ev.kind == "key":
            k = ev.key
            if k in ("TAB", "SHIFT_TAB"):
                self.focus_pane = "nav" if self.focus_pane == "content" else "content"
            elif k == "UP":
                self._move_cursor(-1)
            elif k == "DOWN":
                self._move_cursor(1)
            elif k == "PGUP":
                self._move_cursor(-max(1, self._last_viewport_rows))
            elif k == "PGDN":
                self._move_cursor(max(1, self._last_viewport_rows))
            elif k == "HOME":
                self._jump_cursor(0)
            elif k == "END":
                self._jump_cursor(9999)
            elif k == "LEFT":
                self._cycle_current(-1)
            elif k == "RIGHT":
                self._cycle_current(1)
            elif k == "ENTER":
                if self.focus_pane == "nav":
                    self.focus_pane = "content"
                else:
                    self._activate_current()
            elif k == "CTRL_S":
                self.save_config(silent=False)
            elif k == "CTRL_R":
                self._contextual_rescan()
            elif k == "ESC":
                if self.focus_pane == "nav":
                    self.focus_pane = "content"

    def _move_cursor(self, delta: int) -> None:
        if self.focus_pane == "nav":
            self.section_idx = (self.section_idx + delta) % len(SECTIONS)
            return
        items = self._items_for_section(self.section_idx)
        if not items:
            return
        cur = self.row_cursor[self.section_idx]
        self.row_cursor[self.section_idx] = max(0, min(len(items) - 1, cur + delta))

    def _jump_cursor(self, pos: int) -> None:
        if self.focus_pane == "nav":
            self.section_idx = max(0, min(len(SECTIONS) - 1, pos))
            return
        items = self._items_for_section(self.section_idx)
        if not items:
            return
        self.row_cursor[self.section_idx] = max(0, min(len(items) - 1, pos))

    def _cycle_current(self, delta: int) -> None:
        if self.focus_pane == "nav":
            if delta > 0:
                self.focus_pane = "content"
            return
        items = self._items_for_section(self.section_idx)
        if not items:
            return
        item = items[self.row_cursor[self.section_idx]]
        if item.on_cycle is not None:
            item.on_cycle(delta)

    def _activate_current(self) -> None:
        items = self._items_for_section(self.section_idx)
        if not items:
            return
        item = items[self.row_cursor[self.section_idx]]
        if item.on_activate is not None:
            item.on_activate()

    def _contextual_rescan(self) -> None:
        sec_key = SECTIONS[self.section_idx].key
        if sec_key == "operator":
            self.scan_users(apply_to_cfg=True, silent=False)
        elif sec_key == "hardware":
            self.scan_hardware()
        else:
            self.refresh_deployment_status(silent=False)

    def _toggle_avatar_raw(self) -> None:
        self.avatar_preview_raw = not self.avatar_preview_raw
        if self.avatar_preview_raw:
            self.set_toast("Preview: Original image · 原图预览", tone="info")
        else:
            filter_en, _ = _option_meta(FILTER_OPTIONS, str(self.config["avatar"]["filterPreset"]))
            self.set_toast(f"Preview: Filter {filter_en} · 滤镜预览", tone="info")

    def _handle_zoom_modal(self, _modal: ZoomPreviewModal, ev: InputEvent) -> None:
        if ev.kind == "text":
            if ev.text in ("v", "V"):
                self._toggle_avatar_raw()
            elif ev.text in ("z", "Z", "q", "Q"):
                self.modal = None
            return
        if ev.kind == "key" and ev.key in ("ESC", "ENTER"):
            self.modal = None

    def _handle_mouse_click(self, x: int, y: int) -> None:
        for rect in reversed(self._hit_rects):
            if not rect.contains(x, y):
                continue
            if rect.action == "section":
                self.section_idx = int(rect.payload)
                self.focus_pane = "content"
                return
            if rect.action == "item":
                idx = int(rect.payload)
                self.focus_pane = "content"
                if self.row_cursor[self.section_idx] == idx:
                    self._activate_current()
                else:
                    self.row_cursor[self.section_idx] = idx
                return
            if rect.action == "zoom_preview":
                self._open_zoom_preview()
                return

    def _handle_mouse_wheel(self, x: int, _y: int, delta: int) -> None:
        nx, _, nw, _ = self._nav_rect
        if nx <= x < nx + nw:
            self.section_idx = max(0, min(len(SECTIONS) - 1, self.section_idx + delta))
            return
        items = self._items_for_section(self.section_idx)
        if not items:
            return
        self.focus_pane = "content"
        cur = self.row_cursor[self.section_idx]
        self.row_cursor[self.section_idx] = max(0, min(len(items) - 1, cur + delta))

    def _handle_text_modal(self, modal: TextModal, ev: InputEvent) -> None:
        if ev.kind == "text":
            modal.insert(ev.text)
            return
        if ev.kind != "key":
            return
        k = ev.key
        if k == "ESC":
            self.modal = None
        elif k == "ENTER":
            val = modal.value
            if modal.allow_empty or val.strip():
                self.modal = None
                modal.on_submit(val)
        elif k == "BACKSPACE":
            modal.backspace()
        elif k == "DELETE":
            modal.delete()
        elif k == "LEFT":
            modal.move_cursor(modal.cursor - 1)
        elif k == "RIGHT":
            modal.move_cursor(modal.cursor + 1)
        elif k in ("HOME", "CTRL_A"):
            modal.move_cursor(0)
        elif k in ("END", "CTRL_E"):
            modal.move_cursor(len(modal.value))
        elif k == "CTRL_U":
            modal.value = ""
            modal.cursor = 0
        elif k == "CTRL_W":
            modal.delete_word()

    def _handle_notice_modal(self, modal: NoticeModal, ev: InputEvent) -> None:
        if ev.kind == "mouse_click":
            for rect in reversed(self._hit_rects):
                if rect.action == "modal_btn" and rect.contains(ev.x, ev.y):
                    btn = modal.buttons[int(rect.payload)]
                    self.modal = None
                    if btn.callback is not None:
                        btn.callback()
                    return
            return
        if ev.kind == "text":
            ch = ev.text.lower()
            if ch in ("h", " "):
                modal.selected = (modal.selected - 1) % len(modal.buttons)
            elif ch == "l":
                modal.selected = (modal.selected + 1) % len(modal.buttons)
            elif ch == "y" and modal.buttons:
                btn = modal.buttons[0]
                self.modal = None
                if btn.callback is not None:
                    btn.callback()
            elif ch == "d":
                for btn in modal.buttons:
                    if btn.key == "discard":
                        self.modal = None
                        if btn.callback is not None:
                            btn.callback()
                        return
            elif ch in ("n", "q"):
                self.modal = None
            return
        if ev.kind != "key":
            return
        k = ev.key
        if k == "ESC":
            self.modal = None
        elif k in ("LEFT", "SHIFT_TAB"):
            modal.selected = (modal.selected - 1) % len(modal.buttons)
        elif k in ("RIGHT", "TAB"):
            modal.selected = (modal.selected + 1) % len(modal.buttons)
        elif k == "ENTER":
            btn = modal.buttons[modal.selected]
            self.modal = None
            if btn.callback is not None:
                btn.callback()

    def _handle_file_picker(self, picker: FilePickerModal, ev: InputEvent) -> None:
        if picker.path_mode:
            if ev.kind == "text":
                clean = sanitize_line(ev.text)
                picker.path_input = (
                    picker.path_input[: picker.path_cursor]
                    + clean
                    + picker.path_input[picker.path_cursor :]
                )
                picker.path_cursor += len(clean)
            elif ev.kind == "key":
                k = ev.key
                if k == "ESC":
                    picker.path_mode = False
                elif k == "BACKSPACE":
                    if picker.path_cursor > 0:
                        picker.path_input = (
                            picker.path_input[: picker.path_cursor - 1]
                            + picker.path_input[picker.path_cursor :]
                        )
                        picker.path_cursor -= 1
                elif k == "DELETE":
                    if picker.path_cursor < len(picker.path_input):
                        picker.path_input = (
                            picker.path_input[: picker.path_cursor]
                            + picker.path_input[picker.path_cursor + 1 :]
                        )
                elif k == "LEFT":
                    picker.path_cursor = max(0, picker.path_cursor - 1)
                elif k == "RIGHT":
                    picker.path_cursor = min(len(picker.path_input), picker.path_cursor + 1)
                elif k in ("HOME", "CTRL_A"):
                    picker.path_cursor = 0
                elif k in ("END", "CTRL_E"):
                    picker.path_cursor = len(picker.path_input)
                elif k == "CTRL_U":
                    picker.path_input = ""
                    picker.path_cursor = 0
                elif k == "ENTER":
                    raw = picker.path_input.strip()
                    picker.path_mode = False
                    if raw:
                        target = Path(raw).expanduser()
                        if target.is_dir():
                            picker.current_dir = target
                            picker.selected = 0
                            picker.scroll = 0
                            picker.reload()
                        elif target.is_file():
                            self.modal = None
                            self._import_avatar_path(target)
                        else:
                            picker.error_en = f"Path not found: {target}"
                            picker.error_cn = "指定路径不存在"
            return

        if ev.kind == "mouse_wheel":
            if picker.entries:
                picker.selected = max(0, min(len(picker.entries) - 1, picker.selected + ev.delta))
            return
        if ev.kind == "mouse_click":
            for rect in reversed(self._hit_rects):
                if rect.action == "file_entry" and rect.contains(ev.x, ev.y):
                    idx = int(rect.payload)
                    if picker.selected == idx:
                        self._activate_picker_entry(picker)
                    else:
                        picker.selected = idx
                    return
            return

        if ev.kind == "text":
            ch = ev.text
            if ch == "j":
                self._move_picker(picker, 1)
            elif ch == "k":
                self._move_picker(picker, -1)
            elif ch == "h":
                self._picker_parent(picker)
            elif ch == "/":
                picker.path_mode = True
                picker.path_input = str(picker.current_dir) + "/"
                picker.path_cursor = len(picker.path_input)
            elif ch == ".":
                picker.show_hidden = not picker.show_hidden
                picker.selected = 0
                picker.reload()
            elif ch == "g":
                self._run_zenity_picker(picker)
            elif ch == "q":
                self.modal = None
            return

        if ev.kind != "key":
            return
        k = ev.key
        if k == "ESC":
            self.modal = None
        elif k == "UP":
            self._move_picker(picker, -1)
        elif k == "DOWN":
            self._move_picker(picker, 1)
        elif k == "PGUP":
            self._move_picker(picker, -max(1, self._modal_visible_rows))
        elif k == "PGDN":
            self._move_picker(picker, max(1, self._modal_visible_rows))
        elif k == "HOME":
            picker.selected = 0
        elif k == "END":
            picker.selected = max(0, len(picker.entries) - 1)
        elif k in ("BACKSPACE", "LEFT"):
            self._picker_parent(picker)
        elif k in ("ENTER", "RIGHT"):
            self._activate_picker_entry(picker)

    def _move_picker(self, picker: FilePickerModal, delta: int) -> None:
        if picker.entries:
            picker.selected = max(0, min(len(picker.entries) - 1, picker.selected + delta))

    def _picker_parent(self, picker: FilePickerModal) -> None:
        parent = picker.current_dir.parent
        if parent != picker.current_dir:
            picker.current_dir = parent
            picker.selected = 0
            picker.scroll = 0
            picker.reload()

    def _activate_picker_entry(self, picker: FilePickerModal) -> None:
        if not picker.entries:
            return
        entry = picker.entries[picker.selected]
        if entry.is_dir:
            picker.current_dir = entry.path
            picker.selected = 0
            picker.scroll = 0
            picker.reload()
            return
        self.modal = None
        self._import_avatar_path(entry.path)

    # ── Main Interactive Loop ───────────────────────────────────────────────

    def run(self) -> int:
        color_mode = detect_color_mode(force_plain=False)
        with Terminal() as term:
            self._terminal = term
            last_toast_active = bool(self.toast_msg)
            needs_redraw = True
            try:
                while not self._should_quit and not term.stop_requested:
                    if self._drain_async_events():
                        needs_redraw = True

                    toast_active = bool(self.toast_msg and time.monotonic() < self.toast_until)
                    if toast_active != last_toast_active:
                        last_toast_active = toast_active
                        needs_redraw = True

                    if needs_redraw:
                        cols, rows = term.size()
                        self.cell_aspect = term.cell_aspect()
                        buf = self.render_buffer(cols, rows)
                        term.present(buf.render(color_mode=color_mode, line_sep="\r\n"))
                        needs_redraw = False

                    ev = term.read_event(timeout=0.1)
                    if ev is not None:
                        self.handle_event(ev)
                        needs_redraw = True
            finally:
                self._terminal = None
        return 0


# ── CLI Entrypoint & Headless Verification ──────────────────────────────────


def _parse_wxh(raw: str) -> tuple[int, int]:
    text = raw.strip().lower()
    if "x" not in text:
        raise argparse.ArgumentTypeError("Expected WxH format, e.g. 100x32")
    w_str, h_str = text.split("x", 1)
    try:
        w, h = int(w_str), int(h_str)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("Width and height must be integers") from exc
    if w < 10 or h < 5:
        raise argparse.ArgumentTypeError("Minimum dump size is 10x5")
    return w, h


def _run_self_check(config_path: Path | None) -> int:
    app = BootAniTuiApp(config_path=config_path, eager_probe=True)
    drifts: dict[str, list[tuple[int, int]]] = {}
    for sec in SECTIONS:
        app.section_idx = sec.number - 1
        buf = app.render_buffer(100, 32)
        d = buf.verify_row_widths()
        if d:
            drifts[f"section_{sec.number}_100x32"] = d
        # Also verify narrow 80x24 layout
        buf80 = app.render_buffer(80, 24)
        d80 = buf80.verify_row_widths()
        if d80:
            drifts[f"section_{sec.number}_80x24"] = d80

    # Verify modal rendering widths
    app.section_idx = 1
    d_sec2_116 = app.render_buffer(116, 34).verify_row_widths()
    if d_sec2_116:
        drifts["section_2_116x34"] = d_sec2_116

    app.modal = ZoomPreviewModal()
    d_zoom = app.render_buffer(116, 34).verify_row_widths()
    if d_zoom:
        drifts["modal_zoom_116x34"] = d_zoom

    app.modal = TextModal("Operator Name", "动画显示名称", "Enter name.", "输入名称。", "User", 6, lambda _v: None)
    d_text = app.render_buffer(100, 32).verify_row_widths()
    if d_text:
        drifts["modal_text"] = d_text

    app.open_avatar_picker()
    d_files = app.render_buffer(100, 32).verify_row_widths()
    if d_files:
        drifts["modal_files"] = d_files

    app.modal = NoticeModal(
        "Apply & Sync",
        "同步配置并应用到系统",
        "Saves config.json and runs the system sync helper.",
        "保存并执行提权同步命令。",
        [NoticeButton("ok", "Run", "执行", True), NoticeButton("cancel", "Cancel", "取消", False)],
        command=INSTALL_COMMAND,
    )
    d_notice = app.render_buffer(100, 32).verify_row_widths()
    if d_notice:
        drifts["modal_notice"] = d_notice

    app.modal = None
    ok = len(drifts) == 0
    summary = {
        "ok": ok,
        "version": APP_VERSION,
        "configPath": str(app.config_path),
        "sectionsRendered": len(SECTIONS),
        "usersFound": len(app.users),
        "systemStatus": app.system_status,
        "introEnabled": bool(app.config["introEnabled"]),
        "theme": app.config["theme"],
        "filterPreset": app.config["avatar"]["filterPreset"],
        "pacing": app.config["pacing"],
        "exitEffect": app.config["exitEffect"],
        "previewHostExists": HOST_SCRIPT_PATH.is_file(),
        "widthDrifts": drifts,
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Ubuntu Boot Animation (boot-ani) Terminal User Interface"
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=None,
        help="Override config.json path (defaults to project config.json)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Run headless self-test verifying probes and all 5 rendered sections",
    )
    parser.add_argument(
        "--dump-frame",
        type=_parse_wxh,
        default=None,
        metavar="WxH",
        help="Render a single frame at WxH to stdout and exit",
    )
    parser.add_argument(
        "--section",
        type=int,
        choices=range(1, 6),
        default=1,
        help="Section number (1-5) to display for --dump-frame",
    )
    parser.add_argument(
        "--plain",
        action="store_true",
        help="Strip ANSI escape codes when used with --dump-frame",
    )
    args = parser.parse_args(argv)

    if args.check:
        return _run_self_check(args.config)

    if args.dump_frame is not None:
        cols, rows = args.dump_frame
        app = BootAniTuiApp(
            config_path=args.config,
            initial_section=args.section,
            eager_probe=True,
        )
        buf = app.render_buffer(cols, rows)
        mode = detect_color_mode(force_plain=args.plain)
        out = buf.render(color_mode=mode, line_sep="\n")
        if args.plain:
            out = strip_ansi(out)
        print(out)
        return 0

    if not sys.stdin.isatty() or not sys.stdout.isatty():
        print("Error: Interactive TUI requires a TTY. Use --check or --dump-frame WxH.", file=sys.stderr)
        return 2

    app = BootAniTuiApp(
        config_path=args.config,
        initial_section=args.section,
        eager_probe=True,
    )
    return app.run()


if __name__ == "__main__":
    raise SystemExit(main())
