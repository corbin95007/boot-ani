"""24-bit Truecolor Quadrant-Block (2x2 subpixel) avatar preview decoder, SVG filter engine, and cache."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

from greeter.tui_render import ScreenBuffer, Style

RGB = tuple[int, int, int]
QuadrantCell = tuple[str, str, str]  # (char, fg_hex, bg_hex)
QuadrantGrid = list[list[QuadrantCell]]

PROJECT_ROOT = Path(__file__).resolve().parent.parent

# 🔒 安全修复: 图片大小限制，防止 DoS 攻击
MAX_IMAGE_SIZE = 10 * 1024 * 1024  # 10 MB
MAX_IMAGE_WIDTH = 8000
MAX_IMAGE_HEIGHT = 8000
MAX_IMAGE_PIXELS = MAX_IMAGE_WIDTH * MAX_IMAGE_HEIGHT  # 64M 像素

# Dark charcoal canvas matching Palette.CANVAS_BG (#17171A)
CANVAS_BG_HEX = "#17171A"
CANVAS_BG_RGB: RGB = (0x17, 0x17, 0x1A)
WIREFRAME_BORDER_HEX = "#383840"
WIREFRAME_TICK_HEX = "#4C4C56"

# Standard Unicode Block Elements (U+2580..U+259F) indexed by bitmask (TL=8, TR=4, BL=2, BR=1)
_QUADRANT_CHARS: tuple[str, ...] = (
    " ",       # 0b0000
    "\u2597",  # 0b0001 ▗
    "\u2596",  # 0b0010 ▖
    "\u2584",  # 0b0011 ▄
    "\u259d",  # 0b0100 ▝
    "\u2590",  # 0b0101 ▐
    "\u259e",  # 0b0110 ▞
    "\u259f",  # 0b0111 ▟
    "\u2598",  # 0b1000 ▘
    "\u259a",  # 0b1001 ▚
    "\u258c",  # 0b1010 ▌
    "\u2599",  # 0b1011 ▙
    "\u2580",  # 0b1100 ▀
    "\u259c",  # 0b1101 ▜
    "\u259b",  # 0b1110 ▛
    "\u2588",  # 0b1111 █
)

# All 7 unique non-solid 2-color partitions (fg_mask, bg_mask) for 2x2 subpixels
# Preferred glyphs use upper/left half-blocks, single-corner quadrants, and ▚.
_PARTITIONS: tuple[tuple[int, int, tuple[int, ...], tuple[int, ...]], ...] = (
    # (fg_mask, bg_mask, fg_indices, bg_indices) where indices are 0=TL, 1=TR, 2=BL, 3=BR
    (0b1100, 0b0011, (0, 1), (2, 3)),    # ▀ top vs bottom
    (0b1010, 0b0101, (0, 2), (1, 3)),    # ▌ left vs right
    (0b1000, 0b0111, (0,), (1, 2, 3)),   # ▘ TL vs rest
    (0b0100, 0b1011, (1,), (0, 2, 3)),   # ▝ TR vs rest
    (0b0010, 0b1101, (2,), (0, 1, 3)),   # ▖ BL vs rest
    (0b0001, 0b1110, (3,), (0, 1, 2)),   # ▗ BR vs rest
    (0b1001, 0b0110, (0, 3), (1, 2)),    # ▚ diagonal
)

VALID_PREVIEW_FILTERS = {
    "duotone-cyan",
    "amber-terminal",
    "mono-blueprint",
    "clean-hud",
    "raw",
}

# Exact Rec.709 table LUTs from index.html inline SVG filters
_LUMA_TABLES: dict[str, tuple[tuple[float, ...], tuple[float, ...], tuple[float, ...]]] = {
    "duotone-cyan": (
        (0.06, 0.14, 0.34, 0.66, 0.88),
        (0.08, 0.21, 0.48, 0.77, 0.94),
        (0.11, 0.27, 0.56, 0.84, 0.97),
    ),
    "amber-terminal": (
        (0.08, 0.28, 0.68, 0.92, 0.99),
        (0.05, 0.14, 0.35, 0.58, 0.80),
        (0.03, 0.06, 0.14, 0.26, 0.48),
    ),
    "mono-blueprint": (
        (0.06, 0.18, 0.44, 0.72, 0.90),
        (0.06, 0.19, 0.45, 0.73, 0.91),
        (0.07, 0.21, 0.47, 0.75, 0.93),
    ),
}

_CACHE_LIMIT = 32
_CacheKey = tuple[str, int, int, int, int, str]
_GRID_CACHE: OrderedDict[_CacheKey, tuple[QuadrantGrid | None, "AvatarMeta"]] = OrderedDict()


@dataclass(frozen=True, slots=True)
class AvatarMeta:
    """Metadata and decode status for a previewed avatar image."""

    width: int = 0
    height: int = 0
    fmt: str = ""
    size_bytes: int = 0
    error: str = ""


def _clamp01(val: float) -> float:
    if val <= 0.0:
        return 0.0
    if val >= 1.0:
        return 1.0
    return val


def _interp_table(val: float, table: tuple[float, ...]) -> float:
    c = _clamp01(val)
    if c <= 0.0:
        return table[0]
    if c >= 1.0:
        return table[-1]
    scaled = c * (len(table) - 1)
    idx = min(int(scaled), len(table) - 2)
    frac = scaled - idx
    return table[idx] + (table[idx + 1] - table[idx]) * frac


def _to_u8(val: float) -> int:
    return int(round(_clamp01(val) * 255.0))


def rgb_to_hex(rgb: RGB) -> str:
    """Format an (r, g, b) tuple as #RRGGBB."""
    return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"


def apply_filter_rgb(rgb: RGB, filter_mode: str) -> RGB:
    """Apply the matching index.html SVG filter preset (plus subtle 1.04 contrast) or 'raw'."""
    mode = filter_mode if filter_mode in VALID_PREVIEW_FILTERS else "duotone-cyan"
    r = rgb[0] / 255.0
    g = rgb[1] / 255.0
    b = rgb[2] / 255.0

    if mode == "raw":
        return rgb

    if mode in _LUMA_TABLES:
        luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        tr, tg, tb = _LUMA_TABLES[mode]
        r = _interp_table(luma, tr)
        g = _interp_table(luma, tg)
        b = _interp_table(luma, tb)
    elif mode == "clean-hud":
        # SVG feColorMatrix type="saturate" values="0.72"
        s = 0.72
        sr = (0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b
        sg = (0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b
        sb = (0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b
        # SVG feComponentTransfer type="linear"
        r = _clamp01(1.06 * sr - 0.02)
        g = _clamp01(1.06 * sg - 0.02)
        b = _clamp01(1.08 * sb - 0.01)

    # Subtle contrast(1.04) around 0.5 midpoint to match live greeter grading
    r = (r - 0.5) * 1.04 + 0.5
    g = (g - 0.5) * 1.04 + 0.5
    b = (b - 0.5) * 1.04 + 0.5
    return (_to_u8(r), _to_u8(g), _to_u8(b))


def resolve_avatar_path(raw_path: str, project_root: Path | None = None, alt_root: Path | None = None) -> Path | None:
    """Resolve an avatar path against optional config-local root and project root."""
    text = (raw_path or "").strip()
    if not text:
        return None
    candidate = Path(text).expanduser()
    if candidate.is_absolute():
        return candidate

    roots: list[Path] = []
    if alt_root is not None:
        roots.append(alt_root)
    roots.append(project_root if project_root is not None else PROJECT_ROOT)

    for base in roots:
        resolved = (base / candidate).resolve()
        if resolved.exists():
            return resolved
    return (roots[0] / candidate).resolve()


def _blend_over_canvas(r: int, g: int, b: int, a: int) -> RGB:
    if a >= 255:
        return (r, g, b)
    if a <= 0:
        return CANVAS_BG_RGB
    alpha = a / 255.0
    inv = 1.0 - alpha
    br, bg, bb = CANVAS_BG_RGB
    return (
        int(round(r * alpha + br * inv)),
        int(round(g * alpha + bg * inv)),
        int(round(b * alpha + bb * inv)),
    )


def _decode_with_pillow(
    path: Path,
    pixel_w: int,
    pixel_h: int,
    size_bytes: int,
) -> tuple[list[list[RGB]], AvatarMeta]:
    from PIL import Image, ImageFilter, ImageOps

    # 🔒 安全修复: 验证文件大小限制
    if size_bytes > MAX_IMAGE_SIZE:
        raise ValueError(
            f"Image file size {size_bytes} bytes exceeds maximum {MAX_IMAGE_SIZE} bytes (10 MB)"
        )

    resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
    with Image.open(path) as img:
        fmt = (img.format or path.suffix.lstrip(".") or "IMG").upper()

        # 🔒 安全修复: 验证图片尺寸限制
        orig_w, orig_h = img.size
        if orig_w > MAX_IMAGE_WIDTH or orig_h > MAX_IMAGE_HEIGHT:
            raise ValueError(
                f"Image dimensions {orig_w}×{orig_h} exceed maximum {MAX_IMAGE_WIDTH}×{MAX_IMAGE_HEIGHT}"
            )
        if orig_w * orig_h > MAX_IMAGE_PIXELS:
            raise ValueError(
                f"Image pixel count {orig_w * orig_h} exceeds maximum {MAX_IMAGE_PIXELS}"
            )

        transposed = ImageOps.exif_transpose(img)
        rgba = transposed.convert("RGBA")

        # Composite alpha over dark canvas before crop & resize
        canvas = Image.new("RGBA", rgba.size, (*CANVAS_BG_RGB, 255))
        flat = Image.alpha_composite(canvas, rgba).convert("RGB")

        side = min(orig_w, orig_h)
        if side <= 0:
            raise ValueError("Image has zero dimension")
        left = (orig_w - side) // 2
        top = (orig_h - side) // 2
        cropped = flat.crop((left, top, left + side, top + side))
        resized = cropped.resize((pixel_w, pixel_h), resample)
        sharpened = resized.filter(ImageFilter.UnsharpMask(radius=0.7, percent=105, threshold=2))

        buf = sharpened.tobytes()
        row_stride = pixel_w * 3
        rows: list[list[RGB]] = []
        for py in range(pixel_h):
            base = py * row_stride
            rows.append([
                (buf[base + px * 3], buf[base + px * 3 + 1], buf[base + px * 3 + 2])
                for px in range(pixel_w)
            ])

    return rows, AvatarMeta(width=orig_w, height=orig_h, fmt=fmt, size_bytes=size_bytes)


def _decode_with_gdk_pixbuf(
    path: Path,
    pixel_w: int,
    pixel_h: int,
    size_bytes: int,
) -> tuple[list[list[RGB]], AvatarMeta]:
    import gi

    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf

    # 🔒 安全修复: 验证文件大小限制
    if size_bytes > MAX_IMAGE_SIZE:
        raise ValueError(
            f"Image file size {size_bytes} bytes exceeds maximum {MAX_IMAGE_SIZE} bytes (10 MB)"
        )

    fmt_info, _, _ = GdkPixbuf.Pixbuf.get_file_info(str(path))
    fmt = fmt_info.get_name().upper() if fmt_info is not None else (path.suffix.lstrip(".").upper() or "IMG")

    pb = GdkPixbuf.Pixbuf.new_from_file(str(path))
    oriented = pb.apply_embedded_orientation()
    if oriented is not None:
        pb = oriented

    orig_w = int(pb.get_width())
    orig_h = int(pb.get_height())

    # 🔒 安全修复: 验证图片尺寸限制
    if orig_w > MAX_IMAGE_WIDTH or orig_h > MAX_IMAGE_HEIGHT:
        raise ValueError(
            f"Image dimensions {orig_w}×{orig_h} exceed maximum {MAX_IMAGE_WIDTH}×{MAX_IMAGE_HEIGHT}"
        )
    if orig_w * orig_h > MAX_IMAGE_PIXELS:
        raise ValueError(
            f"Image pixel count {orig_w * orig_h} exceeds maximum {MAX_IMAGE_PIXELS}"
        )

    side = min(orig_w, orig_h)
    if side <= 0:
        raise ValueError("Image has zero dimension")
    left = (orig_w - side) // 2
    top = (orig_h - side) // 2
    sub = pb.new_subpixbuf(left, top, side, side)
    scaled = sub.scale_simple(pixel_w, pixel_h, GdkPixbuf.InterpType.HYPER)
    if scaled is None:
        raise RuntimeError("GdkPixbuf scaling failed")

    pixels = scaled.get_pixels()
    stride = int(scaled.get_rowstride())
    n_ch = int(scaled.get_n_channels())
    has_alpha = bool(scaled.get_has_alpha())

    rows: list[list[RGB]] = []
    for py in range(pixel_h):
        row_off = py * stride
        row_rgb: list[RGB] = []
        for px in range(pixel_w):
            off = row_off + px * n_ch
            r = pixels[off]
            g = pixels[off + 1] if n_ch > 1 else r
            b = pixels[off + 2] if n_ch > 2 else r
            a = pixels[off + 3] if has_alpha and n_ch >= 4 else 255
            row_rgb.append(_blend_over_canvas(r, g, b, a))
        rows.append(row_rgb)

    return rows, AvatarMeta(width=orig_w, height=orig_h, fmt=fmt, size_bytes=size_bytes)


def _decode_square_pixels(
    path: Path,
    pixel_w: int,
    pixel_h: int,
    size_bytes: int,
) -> tuple[list[list[RGB]] | None, AvatarMeta]:
    pil_err: Exception | None = None
    try:
        return _decode_with_pillow(path, pixel_w, pixel_h, size_bytes)
    except ImportError as exc:
        pil_err = exc
    except Exception as exc:  # noqa: BLE001
        pil_err = exc

    try:
        return _decode_with_gdk_pixbuf(path, pixel_w, pixel_h, size_bytes)
    except Exception as gdk_err:  # noqa: BLE001
        detail = str(pil_err or gdk_err)
        if isinstance(pil_err, ImportError):
            detail = f"Decode failed: {gdk_err}"
        return None, AvatarMeta(size_bytes=size_bytes, error=detail)


def _solve_quadrant_cell(p0: RGB, p1: RGB, p2: RGB, p3: RGB) -> QuadrantCell:
    """Pick the minimum-SSE 2-color quadrant block (char, fg_hex, bg_hex) for a 2x2 pixel block."""
    tr = p0[0] + p1[0] + p2[0] + p3[0]
    tg = p0[1] + p1[1] + p2[1] + p3[1]
    tb = p0[2] + p1[2] + p2[2] + p3[2]

    # Exact integer SSE minimization via maximizing 12 * (||S_fg||^2 / |fg| + ||S_bg||^2 / |bg|).
    # Solid (k=4): 3 * ||T||^2. Checked first so uniform blocks stay solid.
    best_score = 3 * (tr * tr + tg * tg + tb * tb)
    best_mask = 0b1111
    best_fg: RGB = ((tr + 2) >> 2, (tg + 2) >> 2, (tb + 2) >> 2)
    best_bg: RGB = best_fg

    if p0 != p1 or p0 != p2 or p0 != p3:
        px = (p0, p1, p2, p3)
        for fg_mask, _bg_mask, fg_idx, bg_idx in _PARTITIONS:
            k_fg = len(fg_idx)
            if k_fg == 1:
                fp = px[fg_idx[0]]
                fr, fg, fb = fp[0], fp[1], fp[2]
                br, bg, bb = tr - fr, tg - fg, tb - fb
                score = 12 * (fr * fr + fg * fg + fb * fb) + 4 * (br * br + bg * bg + bb * bb)
                if score > best_score:
                    best_score = score
                    best_mask = fg_mask
                    best_fg = fp
                    best_bg = ((br + 1) // 3, (bg + 1) // 3, (bb + 1) // 3)
            else:
                fa, fb_p = px[fg_idx[0]], px[fg_idx[1]]
                fr, fg, fb = fa[0] + fb_p[0], fa[1] + fb_p[1], fa[2] + fb_p[2]
                br, bg, bb = tr - fr, tg - fg, tb - fb
                score = 6 * (fr * fr + fg * fg + fb * fb + br * br + bg * bg + bb * bb)
                if score > best_score:
                    best_score = score
                    best_mask = fg_mask
                    best_fg = ((fr + 1) >> 1, (fg + 1) >> 1, (fb + 1) >> 1)
                    best_bg = ((br + 1) >> 1, (bg + 1) >> 1, (bb + 1) >> 1)

    if best_fg == best_bg:
        fg_hex = f"#{best_fg[0]:02X}{best_fg[1]:02X}{best_fg[2]:02X}"
        ch = " " if best_fg == CANVAS_BG_RGB else _QUADRANT_CHARS[0b1111]
        return (ch, fg_hex, fg_hex)

    return (
        _QUADRANT_CHARS[best_mask],
        f"#{best_fg[0]:02X}{best_fg[1]:02X}{best_fg[2]:02X}",
        f"#{best_bg[0]:02X}{best_bg[1]:02X}{best_bg[2]:02X}",
    )


def _cache_put(key: _CacheKey, value: tuple[QuadrantGrid | None, AvatarMeta]) -> None:
    if key in _GRID_CACHE:
        _GRID_CACHE.move_to_end(key)
    _GRID_CACHE[key] = value
    while len(_GRID_CACHE) > _CACHE_LIMIT:
        _GRID_CACHE.popitem(last=False)


def clear_cache() -> None:
    """Clear the decoded quadrant-block image cache."""
    _GRID_CACHE.clear()


def load_avatar_grid(
    raw_path: str,
    cell_cols: int,
    cell_rows: int,
    filter_mode: str = "duotone-cyan",
    *,
    project_root: Path | None = None,
    alt_root: Path | None = None,
) -> tuple[QuadrantGrid | None, AvatarMeta]:
    """Load, square-crop, sharpen, filter, and cache a 2x2 quadrant-block cell grid for `raw_path`."""
    if cell_cols <= 0 or cell_rows <= 0:
        return None, AvatarMeta(error="Invalid preview size")

    resolved = resolve_avatar_path(raw_path, project_root=project_root, alt_root=alt_root)
    if resolved is None:
        return None, AvatarMeta()

    try:
        st = resolved.stat()
    except OSError as exc:
        return None, AvatarMeta(error=f"Missing image: {exc.strerror or exc}")

    if not resolved.is_file():
        return None, AvatarMeta(error="Not a regular image file")

    norm_filter = filter_mode if filter_mode in VALID_PREVIEW_FILTERS else "duotone-cyan"
    cache_key: _CacheKey = (
        str(resolved),
        st.st_mtime_ns,
        st.st_size,
        cell_cols,
        cell_rows,
        norm_filter,
    )
    cached = _GRID_CACHE.get(cache_key)
    if cached is not None:
        _GRID_CACHE.move_to_end(cache_key)
        return cached

    pixel_w = cell_cols * 2
    pixel_h = cell_rows * 2
    rows, meta = _decode_square_pixels(resolved, pixel_w, pixel_h, st.st_size)
    if rows is None:
        result: tuple[QuadrantGrid | None, AvatarMeta] = (None, meta)
        _cache_put(cache_key, result)
        return result

    if norm_filter != "raw":
        filtered_rows = [[apply_filter_rgb(px, norm_filter) for px in row] for row in rows]
    else:
        filtered_rows = rows

    grid: QuadrantGrid = []
    for cy in range(cell_rows):
        top_row = filtered_rows[cy * 2]
        bot_row = filtered_rows[cy * 2 + 1]
        cell_row: list[QuadrantCell] = []
        for cx in range(cell_cols):
            sx = cx * 2
            cell_row.append(
                _solve_quadrant_cell(
                    top_row[sx],
                    top_row[sx + 1],
                    bot_row[sx],
                    bot_row[sx + 1],
                )
            )
        grid.append(cell_row)

    result = (grid, meta)
    _cache_put(cache_key, result)
    return result


def draw_avatar_bitmap(
    buf: ScreenBuffer,
    x: int,
    y: int,
    cell_cols: int,
    cell_rows: int,
    grid: QuadrantGrid,
) -> None:
    """Render a 2x2 quadrant-block truecolor grid directly onto `ScreenBuffer`."""
    row_limit = min(cell_rows, len(grid))
    for r in range(row_limit):
        src_row = grid[r]
        col_limit = min(cell_cols, len(src_row))
        ry = y + r
        for c in range(col_limit):
            ch, fg_hex, bg_hex = src_row[c]
            buf.put_cell(x + c, ry, ch, Style(fg=fg_hex, bg=bg_hex))


def draw_empty_avatar_wireframe(
    buf: ScreenBuffer,
    x: int,
    y: int,
    box_w: int,
    box_h: int,
    *,
    outer_bg: str = CANVAS_BG_HEX,
) -> None:
    """Draw a pure empty geometric wireframe with zero text, initials, or icons inside."""
    if box_w < 2 or box_h < 2:
        return
    border_style = Style(fg=WIREFRAME_BORDER_HEX, bg=outer_bg)
    fill_style = Style(fg=WIREFRAME_BORDER_HEX, bg=CANVAS_BG_HEX)
    tick_style = Style(fg=WIREFRAME_TICK_HEX, bg=CANVAS_BG_HEX)

    buf.draw_box(
        x,
        y,
        box_w,
        box_h,
        border_style=border_style,
        fill_style=fill_style,
        rounded=True,
    )

    # Subtle inner corner bracket ticks only — zero text or symbols inside the frame
    if box_w >= 8 and box_h >= 5:
        ix0 = x + 2
        ix1 = x + box_w - 3
        iy0 = y + 1
        iy1 = y + box_h - 2
        buf.put_cell(ix0, iy0, "┌", tick_style)
        buf.put_cell(ix1, iy0, "┐", tick_style)
        buf.put_cell(ix0, iy1, "└", tick_style)
        buf.put_cell(ix1, iy1, "┘", tick_style)
        if box_w >= 14 and box_h >= 7:
            buf.put_cell(ix0 + 1, iy0, "─", tick_style)
            buf.put_cell(ix1 - 1, iy0, "─", tick_style)
            buf.put_cell(ix0 + 1, iy1, "─", tick_style)
            buf.put_cell(ix1 - 1, iy1, "─", tick_style)
