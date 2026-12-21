"""Pure Python 3 stdlib 2D terminal cell buffer, CJK width engine, palette, and input decoder."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
from functools import lru_cache
import math
import os
from pathlib import Path
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import termios
import time
import tty
from typing import Iterator
import unicodedata

# ── Exact boot-ani Orange + Grey Palette ────────────────────────────────────


@dataclass(frozen=True, slots=True)
class Style:
    """Visual attributes for a single terminal cell."""

    fg: str | None = None
    bg: str | None = None
    bold: bool = False
    dim: bool = False
    underline: bool = False
    reverse: bool = False


class Palette:
    """btop-inspired dark charcoal palette with Ubuntu Orange accents."""

    CANVAS_BG = "#17171A"
    PANEL_BG = "#1C1C20"
    ACTIVE_BG = "#272426"
    BORDER_INACTIVE = "#383840"
    BORDER_ACTIVE = "#E95420"
    DIVIDER = "#2C2C33"
    TEXT_PRIMARY = "#F2F3F5"
    TEXT_SECONDARY = "#929199"
    TEXT_SECONDARY_FOCUS = "#C6C5CC"
    TEXT_MUTED = "#6C6B70"
    ACCENT = "#E95420"
    ACCENT_BRIGHT = "#F06230"
    ACCENT_BG = "#2F1D17"
    GREEN = "#5CE0A1"
    GREEN_BG = "#182822"
    BLUE = "#7DB8FF"
    BLUE_BG = "#1A2330"
    RED = "#EF4444"
    RED_BG = "#2C1B1E"

    # Prebuilt commonly used styles
    CANVAS = Style(fg=TEXT_PRIMARY, bg=CANVAS_BG)
    CANVAS_SECONDARY = Style(fg=TEXT_SECONDARY, bg=CANVAS_BG)
    CANVAS_MUTED = Style(fg=TEXT_MUTED, bg=CANVAS_BG)
    CANVAS_ACCENT = Style(fg=ACCENT, bg=CANVAS_BG, bold=True)
    CANVAS_TITLE = Style(fg=TEXT_PRIMARY, bg=CANVAS_BG, bold=True)
    CANVAS_KEY = Style(fg=ACCENT_BRIGHT, bg=CANVAS_BG, bold=True)
    CANVAS_KEY_LABEL = Style(fg=TEXT_SECONDARY, bg=CANVAS_BG)
    CANVAS_GREEN = Style(fg=GREEN, bg=CANVAS_BG, bold=True)
    CANVAS_BLUE = Style(fg=BLUE, bg=CANVAS_BG, bold=True)
    CANVAS_RED = Style(fg=RED, bg=CANVAS_BG, bold=True)

    PANEL = Style(fg=TEXT_PRIMARY, bg=PANEL_BG)
    PANEL_BOLD = Style(fg=TEXT_PRIMARY, bg=PANEL_BG, bold=True)
    PANEL_SECONDARY = Style(fg=TEXT_SECONDARY, bg=PANEL_BG)
    PANEL_MUTED = Style(fg=TEXT_MUTED, bg=PANEL_BG)
    PANEL_DIVIDER = Style(fg=DIVIDER, bg=PANEL_BG)
    PANEL_ACCENT = Style(fg=ACCENT, bg=PANEL_BG, bold=True)
    PANEL_ACCENT_SOFT = Style(fg=ACCENT_BRIGHT, bg=PANEL_BG)
    PANEL_GREEN = Style(fg=GREEN, bg=PANEL_BG, bold=True)
    PANEL_BLUE = Style(fg=BLUE, bg=PANEL_BG, bold=True)
    PANEL_RED = Style(fg=RED, bg=PANEL_BG, bold=True)

    ACTIVE = Style(fg=TEXT_PRIMARY, bg=ACTIVE_BG)
    ACTIVE_BOLD = Style(fg=TEXT_PRIMARY, bg=ACTIVE_BG, bold=True)
    ACTIVE_SECONDARY = Style(fg=TEXT_SECONDARY_FOCUS, bg=ACTIVE_BG)
    ACTIVE_MUTED = Style(fg=TEXT_MUTED, bg=ACTIVE_BG)
    ACTIVE_BAR = Style(fg=ACCENT, bg=ACTIVE_BG, bold=True)
    ACTIVE_ACCENT = Style(fg=ACCENT_BRIGHT, bg=ACTIVE_BG, bold=True)
    ACTIVE_GREEN = Style(fg=GREEN, bg=ACTIVE_BG, bold=True)
    ACTIVE_BLUE = Style(fg=BLUE, bg=ACTIVE_BG, bold=True)
    ACTIVE_RED = Style(fg=RED, bg=ACTIVE_BG, bold=True)

    BORDER_OFF = Style(fg=BORDER_INACTIVE, bg=PANEL_BG)
    BORDER_ON = Style(fg=BORDER_ACTIVE, bg=PANEL_BG)
    TITLE_NUM_OFF = Style(fg=ACCENT, bg=PANEL_BG)
    TITLE_NUM_ON = Style(fg=ACCENT_BRIGHT, bg=PANEL_BG, bold=True)
    TITLE_TEXT_OFF = Style(fg=TEXT_SECONDARY, bg=PANEL_BG, bold=True)
    TITLE_TEXT_ON = Style(fg=TEXT_PRIMARY, bg=PANEL_BG, bold=True)
    SCROLL_THUMB = Style(fg=ACCENT, bg=PANEL_BG)
    SCROLL_TRACK = Style(fg=BORDER_INACTIVE, bg=PANEL_BG)

    PILL_GREEN = Style(fg=GREEN, bg=GREEN_BG, bold=True)
    PILL_BLUE = Style(fg=BLUE, bg=BLUE_BG, bold=True)
    PILL_ACCENT = Style(fg=ACCENT_BRIGHT, bg=ACCENT_BG, bold=True)
    PILL_RED = Style(fg=RED, bg=RED_BG, bold=True)
    PILL_MUTED = Style(fg=TEXT_SECONDARY, bg=PANEL_BG, bold=True)

    INPUT_BG = "#141418"
    INPUT = Style(fg=TEXT_PRIMARY, bg=INPUT_BG)
    INPUT_CURSOR = Style(fg=INPUT_BG, bg=ACCENT_BRIGHT, bold=True)
    BTN_ACTIVE = Style(fg=TEXT_PRIMARY, bg=ACCENT, bold=True)
    BTN_INACTIVE = Style(fg=TEXT_SECONDARY_FOCUS, bg=ACTIVE_BG)


# ── Width & Text Helpers ────────────────────────────────────────────────────

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_SPACE_TRANS = str.maketrans({"\t": " ", "\n": " ", "\r": " "})


def strip_ansi(text: str) -> str:
    """Remove ANSI CSI escape sequences from text."""
    return _ANSI_RE.sub("", text)


@lru_cache(maxsize=4096)
def char_width(ch: str) -> int:
    """Return exact terminal column width (0, 1, or 2) for a single character."""
    if not ch:
        return 0
    cp = ord(ch)
    if cp < 32 or (0x7F <= cp < 0xA0):
        return 0
    if cp < 0x7F:
        return 1
    cat = unicodedata.category(ch)
    if cat in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def sanitize_line(text: str) -> str:
    """Replace tabs/newlines and strip non-printable control characters."""
    cleaned = text.translate(_SPACE_TRANS)
    out: list[str] = []
    for ch in cleaned:
        if char_width(ch) > 0:
            out.append(ch)
    return "".join(out)


def display_width(text: str) -> int:
    """Compute exact displayed column width of a string (without ANSI codes)."""
    total = 0
    for ch in text:
        total += char_width(ch)
    return total


def truncate_to_width(text: str, max_width: int, ellipsis: str = "…") -> str:
    """Truncate text so its display width never exceeds `max_width`."""
    if max_width <= 0:
        return ""
    clean = sanitize_line(text)
    if display_width(clean) <= max_width:
        return clean
    ell_w = display_width(ellipsis)
    if max_width <= ell_w:
        return "." * max_width
    budget = max_width - ell_w
    parts: list[str] = []
    used = 0
    for ch in clean:
        w = char_width(ch)
        if used + w > budget:
            break
        parts.append(ch)
        used += w
    parts.append(ellipsis)
    return "".join(parts)


def pad_to_width(text: str, width: int, align: str = "left") -> str:
    """Truncate and pad text to exact column `width`."""
    if width <= 0:
        return ""
    clipped = truncate_to_width(text, width)
    gap = max(0, width - display_width(clipped))
    if align == "right":
        return (" " * gap) + clipped
    if align == "center":
        left = gap // 2
        return (" " * left) + clipped + (" " * (gap - left))
    return clipped + (" " * gap)


def wrap_to_width(text: str, max_width: int, max_lines: int = 2) -> list[str]:
    """Simple width-aware line wrapper supporting spaces and CJK breaks."""
    if max_width <= 0 or max_lines <= 0:
        return []
    clean = sanitize_line(text)
    if not clean:
        return [""]
    lines: list[str] = []
    cur: list[str] = []
    cur_w = 0
    i = 0
    n = len(clean)
    while i < n and len(lines) < max_lines:
        ch = clean[i]
        cw = char_width(ch)
        if cur_w + cw > max_width:
            if len(lines) == max_lines - 1:
                rest = "".join(cur) + clean[i:]
                lines.append(truncate_to_width(rest, max_width))
                return lines
            # Try breaking at last space if reasonable
            line_str = "".join(cur)
            sp = line_str.rfind(" ")
            if sp > len(line_str) // 3:
                lines.append(line_str[:sp].rstrip())
                rem = line_str[sp + 1:].lstrip()
                cur = list(rem)
                cur_w = display_width(rem)
                continue
            lines.append(line_str.rstrip())
            cur = []
            cur_w = 0
            if ch == " ":
                i += 1
                continue
        cur.append(ch)
        cur_w += cw
        i += 1
    if cur and len(lines) < max_lines:
        lines.append("".join(cur).rstrip())
    return lines or [""]


# ── ANSI Color Encoding ─────────────────────────────────────────────────────


def detect_color_mode(force_plain: bool = False) -> str:
    """Return 'truecolor', '256', or 'none' based on environment flags."""
    if force_plain or os.environ.get("NO_COLOR"):
        return "none"
    if os.environ.get("NO_TRUECOLOR") == "1":
        return "256"
    colorterm = os.environ.get("COLORTERM", "").lower()
    term = os.environ.get("TERM", "").lower()
    if colorterm in ("truecolor", "24bit"):
        return "truecolor"
    if term in ("linux", "vt100", "vt220", "cons25"):
        return "256"
    return "truecolor"


@lru_cache(maxsize=64)
def _parse_hex_rgb(hex_color: str) -> tuple[int, int, int]:
    clean = hex_color.lstrip("#")
    return (int(clean[0:2], 16), int(clean[2:4], 16), int(clean[4:6], 16))


@lru_cache(maxsize=64)
def hex_to_ansi256(hex_color: str) -> int:
    """Map #RRGGBB to the closest xterm 256-color index."""
    r, g, b = _parse_hex_rgb(hex_color)
    levels = (0, 95, 135, 175, 215, 255)

    def _nearest_idx(val: int) -> int:
        best_i = 0
        best_d = 999
        for i, lvl in enumerate(levels):
            d = abs(val - lvl)
            if d < best_d:
                best_d = d
                best_i = i
        return best_i

    ri, gi, bi = _nearest_idx(r), _nearest_idx(g), _nearest_idx(b)
    cr, cg, cb = levels[ri], levels[gi], levels[bi]
    cube_idx = 16 + (36 * ri) + (6 * gi) + bi
    cube_dist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2

    # Grayscale ramp 232..255 => 8, 18, ..., 238
    gray_avg = (r + g + b) / 3.0
    gray_i = max(0, min(23, int(round((gray_avg - 8.0) / 10.0))))
    gv = 8 + gray_i * 10
    gray_idx = 232 + gray_i
    gray_dist = (r - gv) ** 2 + (g - gv) ** 2 + (b - gv) ** 2

    return gray_idx if gray_dist < cube_dist else cube_idx


@lru_cache(maxsize=512)
def sgr_for_style(style: Style, mode: str) -> str:
    """Build ANSI SGR sequence for `style` under `mode`."""
    if mode == "none":
        return ""
    codes: list[str] = ["0"]
    if style.bold:
        codes.append("1")
    if style.dim:
        codes.append("2")
    if style.underline:
        codes.append("4")
    if style.reverse:
        codes.append("7")
    if style.fg:
        if mode == "truecolor":
            r, g, b = _parse_hex_rgb(style.fg)
            codes.append(f"38;2;{r};{g};{b}")
        else:
            codes.append(f"38;5;{hex_to_ansi256(style.fg)}")
    if style.bg:
        if mode == "truecolor":
            r, g, b = _parse_hex_rgb(style.bg)
            codes.append(f"48;2;{r};{g};{b}")
        else:
            codes.append(f"48;5;{hex_to_ansi256(style.bg)}")
    return f"\x1b[{';'.join(codes)}m"


# ── 2D Virtual Cell Buffer ──────────────────────────────────────────────────


class ScreenBuffer:
    """Column-exact 2D virtual terminal buffer guaranteeing zero CJK border drift."""

    def __init__(self, width: int, height: int, base_style: Style = Palette.CANVAS) -> None:
        self.width = max(1, int(width))
        self.height = max(1, int(height))
        self.base_style = base_style
        self.chars: list[list[str]] = [[" "] * self.width for _ in range(self.height)]
        self.styles: list[list[Style]] = [[base_style] * self.width for _ in range(self.height)]

    def clear(self, style: Style | None = None) -> None:
        fill = style if style is not None else self.base_style
        for y in range(self.height):
            self.chars[y] = [" "] * self.width
            self.styles[y] = [fill] * self.width

    def _clear_wide_overlap(self, x: int, y: int) -> None:
        row = self.chars[y]
        if row[x] == "" and x > 0:
            row[x - 1] = " "
            row[x] = " "
        elif x + 1 < self.width and row[x + 1] == "":
            row[x] = " "
            row[x + 1] = " "

    def put_cell(self, x: int, y: int, ch: str, style: Style) -> int:
        """Write one printable glyph at `(x, y)` and return columns consumed."""
        if not (0 <= y < self.height and 0 <= x < self.width):
            return 0
        w = char_width(ch)
        if w == 0:
            return 0
        row_c = self.chars[y]
        row_s = self.styles[y]
        if w == 2:
            if x + 1 >= self.width:
                self._clear_wide_overlap(x, y)
                row_c[x] = " "
                row_s[x] = style
                return 1
            self._clear_wide_overlap(x, y)
            self._clear_wide_overlap(x + 1, y)
            row_c[x] = ch
            row_s[x] = style
            row_c[x + 1] = ""
            row_s[x + 1] = style
            return 2
        self._clear_wide_overlap(x, y)
        row_c[x] = ch
        row_s[x] = style
        return 1

    def fill_rect(self, x: int, y: int, w: int, h: int, ch: str = " ", style: Style | None = None) -> None:
        if w <= 0 or h <= 0:
            return
        st = style if style is not None else self.base_style
        glyph = ch if char_width(ch) == 1 else " "
        x0 = max(0, x)
        y0 = max(0, y)
        x1 = min(self.width, x + w)
        y1 = min(self.height, y + h)
        if x0 >= x1 or y0 >= y1:
            return
        for ry in range(y0, y1):
            row_c = self.chars[ry]
            row_s = self.styles[ry]
            if row_c[x0] == "" and x0 > 0:
                row_c[x0 - 1] = " "
            if x1 < self.width and row_c[x1] == "":
                row_c[x1] = " "
            for rx in range(x0, x1):
                row_c[rx] = glyph
                row_s[rx] = st

    def put_text(
        self,
        x: int,
        y: int,
        text: str,
        style: Style,
        max_width: int | None = None,
        align: str = "left",
    ) -> int:
        if not (0 <= y < self.height):
            return 0
        avail = self.width - x if max_width is None else min(max_width, self.width - x)
        if x < 0:
            avail += x
        if avail <= 0:
            return 0
        if max_width is not None and align != "left":
            rendered = pad_to_width(text, avail, align=align)
        else:
            rendered = truncate_to_width(text, avail)
        cx = x
        end_x = x + avail
        for ch in rendered:
            cw = char_width(ch)
            if cw == 0:
                continue
            if cx + cw > end_x:
                break
            if cx >= 0:
                self.put_cell(cx, y, ch, style)
            cx += cw
        return max(0, cx - max(0, x))

    def put_spans(
        self,
        x: int,
        y: int,
        spans: list[tuple[str, Style]],
        max_width: int | None = None,
    ) -> int:
        if not (0 <= y < self.height):
            return 0
        avail = self.width - x if max_width is None else min(max_width, self.width - x)
        if avail <= 0:
            return 0
        cx = x
        remaining = avail
        for text, style in spans:
            if remaining <= 0:
                break
            clean = sanitize_line(text)
            if not clean:
                continue
            if display_width(clean) > remaining:
                clean = truncate_to_width(clean, remaining)
            for ch in clean:
                cw = char_width(ch)
                if cw == 0 or cw > remaining:
                    continue
                self.put_cell(cx, y, ch, style)
                cx += cw
                remaining -= cw
        return cx - x

    def hline(self, x: int, y: int, length: int, ch: str = "─", style: Style = Palette.PANEL_DIVIDER) -> None:
        if length <= 0 or not (0 <= y < self.height):
            return
        glyph = ch if char_width(ch) == 1 else "─"
        x0 = max(0, x)
        x1 = min(self.width, x + length)
        for rx in range(x0, x1):
            self.put_cell(rx, y, glyph, style)

    def vline(self, x: int, y: int, length: int, ch: str = "│", style: Style = Palette.BORDER_OFF) -> None:
        if length <= 0 or not (0 <= x < self.width):
            return
        glyph = ch if char_width(ch) == 1 else "│"
        y0 = max(0, y)
        y1 = min(self.height, y + length)
        for ry in range(y0, y1):
            self.put_cell(x, ry, glyph, style)

    def draw_box(
        self,
        x: int,
        y: int,
        w: int,
        h: int,
        *,
        title_spans: list[tuple[str, Style]] | None = None,
        right_title_spans: list[tuple[str, Style]] | None = None,
        border_style: Style = Palette.BORDER_OFF,
        fill_style: Style | None = Palette.PANEL,
        rounded: bool = True,
    ) -> None:
        if w < 2 or h < 2:
            return
        tl, tr, bl, br = ("╭", "╮", "╰", "╯") if rounded else ("┌", "┐", "└", "┘")
        if fill_style is not None and w > 2 and h > 2:
            self.fill_rect(x + 1, y + 1, w - 2, h - 2, " ", fill_style)

        self.put_cell(x, y, tl, border_style)
        self.hline(x + 1, y, w - 2, "─", border_style)
        self.put_cell(x + w - 1, y, tr, border_style)

        if h > 2:
            self.vline(x, y + 1, h - 2, "│", border_style)
            self.vline(x + w - 1, y + 1, h - 2, "│", border_style)

        self.put_cell(x, y + h - 1, bl, border_style)
        self.hline(x + 1, y + h - 1, w - 2, "─", border_style)
        self.put_cell(x + w - 1, y + h - 1, br, border_style)

        right_used = 0
        if right_title_spans and w > 6:
            right_w = sum(display_width(sanitize_line(t)) for t, _ in right_title_spans)
            max_r = max(0, w - 6)
            used_r = min(right_w, max_r)
            if used_r > 0:
                rx = x + w - 2 - used_r
                self.put_spans(rx, y, right_title_spans, max_width=used_r)
                right_used = used_r + 2

        if title_spans and w > 4:
            max_t = max(0, w - 4 - right_used)
            if max_t > 0:
                self.put_spans(x + 2, y, title_spans, max_width=max_t)

    def draw_scrollbar(
        self,
        x: int,
        y: int,
        height: int,
        total_items: int,
        visible_items: int,
        offset: int,
        track_style: Style = Palette.SCROLL_TRACK,
        thumb_style: Style = Palette.SCROLL_THUMB,
    ) -> None:
        if height <= 0 or total_items <= visible_items or visible_items <= 0:
            return
        thumb_h = max(1, int(round(height * (visible_items / total_items))))
        thumb_h = min(height, thumb_h)
        max_offset = max(1, total_items - visible_items)
        max_top = max(0, height - thumb_h)
        thumb_top = int(round((max(0, min(max_offset, offset)) / max_offset) * max_top))
        for i in range(height):
            if thumb_top <= i < thumb_top + thumb_h:
                self.put_cell(x, y + i, "┃", thumb_style)
            else:
                self.put_cell(x, y + i, "│", track_style)

    def render(self, color_mode: str = "truecolor", line_sep: str = "\r\n") -> str:
        """Serialize the 2D buffer into minimal ANSI sequences."""
        rows_out: list[str] = []
        for y in range(self.height):
            row_c = self.chars[y]
            row_s = self.styles[y]
            if color_mode == "none":
                rows_out.append("".join(ch for ch in row_c if ch != ""))
                continue
            parts: list[str] = []
            prev_style: Style | None = None
            for x in range(self.width):
                ch = row_c[x]
                if ch == "":
                    continue
                st = row_s[x]
                if st != prev_style:
                    parts.append(sgr_for_style(st, color_mode))
                    prev_style = st
                parts.append(ch)
            parts.append("\x1b[0m")
            rows_out.append("".join(parts))
        return line_sep.join(rows_out)

    def verify_row_widths(self) -> list[tuple[int, int]]:
        """Return list of `(row_index, actual_width)` for any row drifting from `self.width`."""
        drifts: list[tuple[int, int]] = []
        for y in range(self.height):
            w = 0
            row_c = self.chars[y]
            for x in range(self.width):
                ch = row_c[x]
                if ch == "":
                    continue
                w += char_width(ch)
            if w != self.width:
                drifts.append((y, w))
        return drifts


# ── Input Events & Raw Terminal Session ─────────────────────────────────────


@dataclass(frozen=True, slots=True)
class InputEvent:
    """Normalized keyboard, mouse, or resize event."""

    kind: str  # "key", "text", "mouse_click", "mouse_wheel", "resize"
    key: str = ""
    text: str = ""
    x: int = 0
    y: int = 0
    delta: int = 0


_MOUSE_SGR_RE = re.compile(rb"^\x1b\[<(\d+);(\d+);(\d+)([Mm])")
_CSI_SEQ_RE = re.compile(rb"^\x1b\[([0-9;]*)([A-Za-z~])")
_SS3_SEQ_RE = re.compile(rb"^\x1bO([A-Za-z])")
_CSI_CELL_SIZE_RE = re.compile(rb"\x1b\[6;(\d+);(\d+)t")

MIN_CELL_ASPECT = 1.2
MAX_CELL_ASPECT = 3.5
DEFAULT_CELL_ASPECT = 2.50
VSCODE_CELL_ASPECT = 2.05
_UBUNTU_SANS_MONO_PATH = Path("/usr/share/fonts/truetype/ubuntu/UbuntuSansMono[wght].ttf")
_PTYXIS_UUID_RE = re.compile(r"^[0-9a-fA-F-]+$")


def _valid_cell_aspect(val: float) -> float | None:
    if not math.isfinite(val):
        return None
    if MIN_CELL_ASPECT <= val <= MAX_CELL_ASPECT:
        return val
    return None


def _detect_tiocgwinsz_aspect(fd: int | None = None) -> float | None:
    candidates: list[int] = []
    if fd is not None:
        candidates.append(fd)
    else:
        for stream in (sys.stdout, sys.stdin):
            try:
                candidates.append(stream.fileno())
            except (AttributeError, OSError, ValueError):
                continue

    for target_fd in candidates:
        try:
            if not os.isatty(target_fd):
                continue
            packed = fcntl.ioctl(target_fd, termios.TIOCGWINSZ, b"\x00" * 8)
            rows, cols, xpixel, ypixel = struct.unpack("HHHH", packed)
        except OSError:
            continue
        if rows > 0 and cols > 0 and xpixel > 0 and ypixel > 0:
            aspect = _valid_cell_aspect((ypixel / rows) / (xpixel / cols))
            if aspect is not None:
                return aspect
    return None


def _probe_csi_cell_aspect(
    fd_in: int,
    stream_out=None,
    timeout: float = 0.04,
) -> tuple[float | None, bytes]:
    """Query XTWINOPS CSI 16 t for cell pixel height/width, preserving non-response bytes."""
    if not os.isatty(fd_in):
        return None, b""
    query = "\x1b[16t"
    try:
        if stream_out is not None:
            stream_out.write(query)
            stream_out.flush()
        else:
            os.write(fd_in, query.encode("ascii"))
    except (OSError, ValueError):
        return None, b""

    acc = bytearray()
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            rlist, _, _ = select.select([fd_in], [], [], remaining)
        except (InterruptedError, OSError, ValueError):
            break
        if not rlist:
            break
        try:
            chunk = os.read(fd_in, 1024)
        except (InterruptedError, OSError):
            break
        if not chunk:
            break
        acc.extend(chunk)
        match = _CSI_CELL_SIZE_RE.search(acc)
        if match:
            try:
                cell_h = int(match.group(1))
                cell_w = int(match.group(2))
            except ValueError:
                cell_h = 0
                cell_w = 0
            leftover = bytes(acc[: match.start()]) + bytes(acc[match.end() :])
            aspect = _valid_cell_aspect(cell_h / cell_w) if cell_h > 0 and cell_w > 0 else None
            return aspect, leftover
    return None, bytes(acc)


def _gsettings_get(schema_or_path: str, key: str) -> str | None:
    gsettings = shutil.which("gsettings")
    if not gsettings:
        return None
    try:
        proc = subprocess.run(
            [gsettings, "get", schema_or_path, key],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    val = proc.stdout.strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        val = val[1:-1]
    return val or None


def _parse_scale_factor(raw: str | None, default: float = 1.0) -> float:
    if not raw:
        return default
    try:
        val = float(raw.strip())
    except ValueError:
        return default
    if math.isfinite(val) and 0.5 <= val <= 3.0:
        return val
    return default


@lru_cache(maxsize=1)
def _detect_pango_cell_aspect() -> float | None:
    """Measure real Pango/VTE fontset cell height/width ratio without a GTK display."""
    font_name = "Ubuntu Sans Mono 11"
    use_sys = _gsettings_get("org.gnome.Ptyxis", "use-system-font")
    if use_sys is not None and use_sys.lower() == "false":
        ptyxis_font = _gsettings_get("org.gnome.Ptyxis", "font-name")
        if ptyxis_font:
            font_name = ptyxis_font
    else:
        sys_font = _gsettings_get("org.gnome.desktop.interface", "monospace-font-name")
        if sys_font:
            font_name = sys_font

    text_scaling = _parse_scale_factor(
        _gsettings_get("org.gnome.desktop.interface", "text-scaling-factor"),
        default=1.0,
    )

    scale_mul = 1.0
    profile_uuid = os.environ.get("PTYXIS_PROFILE", "").strip() or (
        _gsettings_get("org.gnome.Ptyxis", "default-profile-uuid") or ""
    )
    if profile_uuid and _PTYXIS_UUID_RE.match(profile_uuid):
        prof_schema = f"org.gnome.Ptyxis.Profile:/org/gnome/Ptyxis/Profiles/{profile_uuid}/"
        cell_h_scale = _parse_scale_factor(_gsettings_get(prof_schema, "cell-height-scale"), default=1.0)
        cell_w_scale = _parse_scale_factor(_gsettings_get(prof_schema, "cell-width-scale"), default=1.0)
        scale_mul = cell_h_scale / cell_w_scale

    try:
        import gi

        gi.require_version("Pango", "1.0")
        gi.require_version("PangoCairo", "1.0")
        from gi.repository import Pango, PangoCairo

        # Use PangoCairo's default FcFontMap context directly so this works headless
        # with no GTK display connection and even when python3-gi-cairo is not installed.
        font_map = PangoCairo.font_map_get_default()
        ctx = font_map.create_context()
        PangoCairo.context_set_resolution(ctx, 96.0 * text_scaling)
        desc = Pango.FontDescription.from_string(font_name)
        metrics = ctx.get_metrics(desc, None)
        if metrics is None:
            return None

        # Pango's get_height() includes OS/2 line gap and matches Vte.Terminal char_height
        # (e.g. Ubuntu Sans Mono 11 + Noto Sans CJK SC => 22px, whereas ascent+descent is 23px).
        height_pango = metrics.get_height() if hasattr(metrics, "get_height") else 0
        if height_pango <= 0:
            height_pango = metrics.get_ascent() + metrics.get_descent()
        digit_w_pango = metrics.get_approximate_digit_width()
        if height_pango <= 0 or digit_w_pango <= 0:
            return None

        cell_h = math.ceil(height_pango / Pango.SCALE)
        cell_w = math.ceil(digit_w_pango / Pango.SCALE)
        if cell_h <= 0 or cell_w <= 0:
            return None
        return _valid_cell_aspect((cell_h / cell_w) * scale_mul)
    except (ImportError, ValueError, RuntimeError, OSError, AttributeError, TypeError, KeyError):
        return None


@lru_cache(maxsize=1)
def _detect_pillow_cell_aspect() -> float:
    """Measure local monospace font metrics via Pillow, falling back to DEFAULT_CELL_ASPECT."""
    candidates: list[Path] = [_UBUNTU_SANS_MONO_PATH]
    fc_match = shutil.which("fc-match")
    if fc_match:
        try:
            proc = subprocess.run(
                [fc_match, "-f", "%{file}", "monospace"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=1.0,
                check=False,
            )
            matched = proc.stdout.strip()
            if proc.returncode == 0 and matched:
                path = Path(matched)
                if path not in candidates:
                    candidates.append(path)
        except (OSError, subprocess.SubprocessError):
            pass

    try:
        from PIL import ImageFont
    except ImportError:
        return DEFAULT_CELL_ASPECT

    for font_path in candidates:
        if not font_path.is_file():
            continue
        try:
            font = ImageFont.truetype(str(font_path), 15)
            ascent, descent = font.getmetrics()
            advance = float(font.getlength("M"))
        except (OSError, ValueError):
            continue
        if advance > 0 and (ascent + descent) > 0:
            aspect = _valid_cell_aspect((ascent + descent) / advance)
            if aspect is not None:
                return aspect
    return DEFAULT_CELL_ASPECT


def _detect_font_cell_aspect() -> float:
    """Return VS Code xterm.js ratio, Pango fontset ratio, Pillow fallback, or DEFAULT_CELL_ASPECT."""
    if os.environ.get("TERM_PROGRAM", "").lower() == "vscode":
        return VSCODE_CELL_ASPECT

    pango_aspect = _detect_pango_cell_aspect()
    if pango_aspect is not None:
        return pango_aspect

    return _detect_pillow_cell_aspect()


def detect_cell_aspect(fd: int | None = None, probe_escape: bool = False) -> float:
    """Detect terminal cell height/width ratio using TIOCGWINSZ, CSI 16 t, or font metrics."""
    ioctl_aspect = _detect_tiocgwinsz_aspect(fd=fd)
    if ioctl_aspect is not None:
        return ioctl_aspect

    if probe_escape:
        probe_fd: int | None = fd
        if probe_fd is None:
            try:
                probe_fd = sys.stdin.fileno()
            except (AttributeError, OSError, ValueError):
                probe_fd = None
        if probe_fd is not None:
            out_stream = sys.stdout if fd is None else None
            csi_aspect, _ = _probe_csi_cell_aspect(probe_fd, stream_out=out_stream, timeout=0.04)
            if csi_aspect is not None:
                return csi_aspect

    return _detect_font_cell_aspect()

_CSI_KEY_MAP = {
    (b"", b"A"): "UP",
    (b"", b"B"): "DOWN",
    (b"", b"C"): "RIGHT",
    (b"", b"D"): "LEFT",
    (b"", b"H"): "HOME",
    (b"", b"F"): "END",
    (b"", b"Z"): "SHIFT_TAB",
    (b"1", b"~"): "HOME",
    (b"3", b"~"): "DELETE",
    (b"4", b"~"): "END",
    (b"5", b"~"): "PGUP",
    (b"6", b"~"): "PGDN",
    (b"7", b"~"): "HOME",
    (b"8", b"~"): "END",
}

_SS3_KEY_MAP = {
    b"A": "UP",
    b"B": "DOWN",
    b"C": "RIGHT",
    b"D": "LEFT",
    b"H": "HOME",
    b"F": "END",
}


class Terminal:
    """Context-managed raw terminal with alt-screen, SGR mouse, sync output, and SIGWINCH."""

    def __init__(self, stream_in=None, stream_out=None) -> None:
        self._in = stream_in if stream_in is not None else sys.stdin
        self._out = stream_out if stream_out is not None else sys.stdout
        self._fd = self._in.fileno()
        self._orig_termios: list | None = None
        self._orig_sigwinch = None
        self._orig_sigterm = None
        self._orig_sigint = None
        self._active = False
        self._buf = bytearray()
        self._cell_aspect: float = DEFAULT_CELL_ASPECT
        self.resized = False
        self.stop_requested = False

    def _out_fd(self) -> int:
        try:
            return self._out.fileno()
        except (AttributeError, OSError, ValueError):
            return self._fd

    def _detect_live_aspect(self, *, probe_escape: bool = False) -> float:
        ioctl_aspect = _detect_tiocgwinsz_aspect(fd=self._out_fd())
        if ioctl_aspect is None and self._out_fd() != self._fd:
            ioctl_aspect = _detect_tiocgwinsz_aspect(fd=self._fd)
        if ioctl_aspect is not None:
            return ioctl_aspect
        if probe_escape:
            csi_aspect, leftover = _probe_csi_cell_aspect(self._fd, stream_out=self._out, timeout=0.04)
            if leftover:
                self._buf = bytearray(leftover) + self._buf
            if csi_aspect is not None:
                return csi_aspect
        return _detect_font_cell_aspect()

    def _write_raw(self, data: str) -> None:
        try:
            self._out.write(data)
            self._out.flush()
        except OSError:
            pass

    def _enter_modes(self) -> None:
        self._orig_termios = termios.tcgetattr(self._fd)
        tty.setraw(self._fd, when=termios.TCSADRAIN)
        # Keep OPOST disabled for raw framing; enable alt-screen, hide cursor, disable wrap, SGR mouse.
        self._write_raw(
            "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H"
        )
        self._active = True

    def _leave_modes(self) -> None:
        if self._active:
            self._write_raw(
                "\x1b[?1006l\x1b[?1000l\x1b[?7h\x1b[?25h\x1b[0m\x1b[?1049l"
            )
            self._active = False
        if self._orig_termios is not None:
            try:
                termios.tcsetattr(self._fd, termios.TCSADRAIN, self._orig_termios)
            except termios.error:
                pass
            self._orig_termios = None

    def _handle_sigwinch(self, _signum: int, _frame) -> None:
        self.resized = True

    def _handle_stop(self, _signum: int, _frame) -> None:
        self.stop_requested = True

    def __enter__(self) -> "Terminal":
        self._orig_sigwinch = signal.signal(signal.SIGWINCH, self._handle_sigwinch)
        self._orig_sigterm = signal.signal(signal.SIGTERM, self._handle_stop)
        self._orig_sigint = signal.signal(signal.SIGINT, self._handle_stop)
        try:
            self._enter_modes()
            self._cell_aspect = self._detect_live_aspect(probe_escape=True)
        except Exception:
            self._leave_modes()
            self._restore_signals()
            raise
        return self

    def _restore_signals(self) -> None:
        if self._orig_sigwinch is not None:
            signal.signal(signal.SIGWINCH, self._orig_sigwinch)
            self._orig_sigwinch = None
        if self._orig_sigterm is not None:
            signal.signal(signal.SIGTERM, self._orig_sigterm)
            self._orig_sigterm = None
        if self._orig_sigint is not None:
            signal.signal(signal.SIGINT, self._orig_sigint)
            self._orig_sigint = None

    def __exit__(self, _exc_type, _exc, _tb) -> None:
        try:
            self._leave_modes()
        finally:
            self._restore_signals()

    @contextmanager
    def suspended(self) -> Iterator[None]:
        """Temporarily exit alt-screen and restore cooked mode for external interactive commands."""
        self._leave_modes()
        prev_int = signal.signal(signal.SIGINT, signal.default_int_handler)
        try:
            yield
        finally:
            signal.signal(signal.SIGINT, prev_int)
            self._buf.clear()
            self._enter_modes()
            self._cell_aspect = self._detect_live_aspect(probe_escape=True)
            self.resized = True

    def cell_aspect(self) -> float:
        """Return live terminal cell height/width ratio, refreshing TIOCGWINSZ on zoom/resize."""
        ioctl_aspect = _detect_tiocgwinsz_aspect(fd=self._out_fd())
        if ioctl_aspect is None and self._out_fd() != self._fd:
            ioctl_aspect = _detect_tiocgwinsz_aspect(fd=self._fd)
        if ioctl_aspect is not None:
            self._cell_aspect = ioctl_aspect
        return self._cell_aspect

    def size(self) -> tuple[int, int]:
        ts = shutil.get_terminal_size(fallback=(100, 30))
        return max(1, ts.columns), max(1, ts.lines)

    def present(self, frame_ansi: str) -> None:
        """Flush a full frame inside synchronized output markers (DEC 2026)."""
        self._write_raw(f"\x1b[?2026h\x1b[H{frame_ansi}\x1b[?2026l")

    def _read_more(self, timeout: float) -> bool:
        try:
            rlist, _, _ = select.select([self._fd], [], [], timeout)
        except InterruptedError:
            return False
        except OSError:
            return False
        if not rlist:
            return False
        try:
            chunk = os.read(self._fd, 4096)
        except InterruptedError:
            return False
        except OSError:
            self.stop_requested = True
            return False
        if not chunk:
            self.stop_requested = True
            return False
        self._buf.extend(chunk)
        return True

    def _parse_buffered_event(self) -> InputEvent | None:
        if not self._buf:
            return None
        b0 = self._buf[0]

        if b0 == 0x1B:
            data = bytes(self._buf)
            m_mouse = _MOUSE_SGR_RE.match(data)
            if m_mouse:
                del self._buf[: m_mouse.end()]
                btn = int(m_mouse.group(1))
                cx = int(m_mouse.group(2)) - 1
                cy = int(m_mouse.group(3)) - 1
                pressed = m_mouse.group(4) == b"M"
                if pressed and btn == 0:
                    return InputEvent("mouse_click", x=cx, y=cy)
                if pressed and btn == 64:
                    return InputEvent("mouse_wheel", delta=-1, x=cx, y=cy)
                if pressed and btn == 65:
                    return InputEvent("mouse_wheel", delta=1, x=cx, y=cy)
                return None

            m_csi = _CSI_SEQ_RE.match(data)
            if m_csi:
                del self._buf[: m_csi.end()]
                params, final = m_csi.group(1), m_csi.group(2)
                key = _CSI_KEY_MAP.get((params, final))
                if key:
                    return InputEvent("key", key=key)
                # Strip modifier params like 1;5C
                if b";" in params:
                    suffix = params.split(b";")[-1]
                    if final in (b"A", b"B", b"C", b"D", b"H", b"F"):
                        base = _CSI_KEY_MAP.get((b"", final), "")
                        if base:
                            return InputEvent("key", key=f"MOD_{suffix.decode()}_{base}")
                return None

            m_ss3 = _SS3_SEQ_RE.match(data)
            if m_ss3:
                del self._buf[: m_ss3.end()]
                key = _SS3_KEY_MAP.get(m_ss3.group(1))
                if key:
                    return InputEvent("key", key=key)
                return None

            # Wait briefly if this might be an incomplete escape sequence
            if len(data) == 1:
                if self._read_more(0.03):
                    return self._parse_buffered_event()
                del self._buf[:1]
                return InputEvent("key", key="ESC")
            if data[1:2] in (b"[", b"O") and len(data) < 20:
                # Could be partial CSI/mouse sequence
                if self._read_more(0.02):
                    return self._parse_buffered_event()
            del self._buf[:1]
            return InputEvent("key", key="ESC")

        # Single-byte control keys
        if b0 == 0x03:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_C")
        if b0 == 0x13:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_S")
        if b0 == 0x12:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_R")
        if b0 == 0x01:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_A")
        if b0 == 0x05:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_E")
        if b0 == 0x15:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_U")
        if b0 == 0x17:
            del self._buf[:1]
            return InputEvent("key", key="CTRL_W")
        if b0 in (0x0D, 0x0A):
            del self._buf[:1]
            return InputEvent("key", key="ENTER")
        if b0 == 0x09:
            del self._buf[:1]
            return InputEvent("key", key="TAB")
        if b0 in (0x7F, 0x08):
            del self._buf[:1]
            return InputEvent("key", key="BACKSPACE")
        if b0 < 0x20:
            del self._buf[:1]
            return None

        # ASCII printable
        if b0 < 0x80:
            del self._buf[:1]
            ch = chr(b0)
            return InputEvent("text", key=ch, text=ch)

        # Multi-byte UTF-8 sequence (e.g., CJK input / paste)
        if (b0 & 0xE0) == 0xC0:
            need = 2
        elif (b0 & 0xF0) == 0xE0:
            need = 3
        elif (b0 & 0xF8) == 0xF0:
            need = 4
        else:
            del self._buf[:1]
            return None

        if len(self._buf) < need:
            self._read_more(0.03)
        if len(self._buf) < need:
            del self._buf[:1]
            return None
        raw = bytes(self._buf[:need])
        del self._buf[:need]
        try:
            ch = raw.decode("utf-8")
        except UnicodeDecodeError:
            return None
        return InputEvent("text", key=ch, text=ch)

    def read_event(self, timeout: float = 0.1) -> InputEvent | None:
        if self.resized:
            self.resized = False
            return InputEvent("resize")
        if self._buf:
            return self._parse_buffered_event()
        if not self._read_more(timeout):
            if self.resized:
                self.resized = False
                return InputEvent("resize")
            return None
        return self._parse_buffered_event()
