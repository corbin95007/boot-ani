/**
 * Visual Layout Studio — Stage Fit & Static Asset Hydrator
 * - Scales & centers fixed 1920x1080 #stage[data-canvas-stage] into viewport
 * - Reserves top nav bar (48px) and, when dev-editor.js is active, right panel (304px)
 * - Syncs .studio-nav links with ?edit=1 across shot pages
 * - Hydrates [data-static-iso], [data-static-barcode], and [data-static-hex-matrix] once (0 rAF / 0 timers)
 */
(function () {
  "use strict";

  const STAGE_W = 1920;
  const STAGE_H = 1080;
  const NAV_TOP_RESERVE = 0;
  const SIDE_PAD = 0;
  const EDITOR_RIGHT_RESERVE = 304; // dev-editor.js .panel: right 16px + width 272px + 16px margin

  let _dispatchingResize = false;
  let _lastEditingState = null;
  let _observedHost = null;

  function isEditorActive() {
    const host = document.getElementById("vls-root-host");
    if (host) {
      return host.style.display !== "none" && getComputedStyle(host).display !== "none";
    }
    return new URLSearchParams(location.search).get("edit") === "1";
  }

  function syncNavLinks(editing) {
    const links = document.querySelectorAll(".studio-nav a[href]");
    links.forEach((a) => {
      const rawHref = a.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#")) return;
      if (!/shot-\d+\.html/i.test(rawHref) && !a.hasAttribute("data-shot-link")) {
        return;
      }
      try {
        const url = new URL(rawHref, location.href);
        if (editing) {
          url.searchParams.set("edit", "1");
        } else {
          url.searchParams.delete("edit");
        }
        const fileName = url.pathname.split("/").pop() || rawHref;
        const search = url.search ? url.search : "";
        const hash = url.hash ? url.hash : "";
        a.setAttribute("href", "./" + fileName + search + hash);
      } catch (_) {}
    });
  }

  function fitStage(options) {
    const notifyEditor = Boolean(options && options.notifyEditor);
    const stage = document.querySelector("#stage[data-canvas-stage], [data-canvas-stage]");
    const editing = isEditorActive();

    document.documentElement.classList.toggle("is-vls-editing", editing);
    if (document.body) {
      document.body.classList.toggle("is-vls-editing", editing);
    }

    syncNavLinks(editing);

    if (!stage) return;

    const padLeft = SIDE_PAD;
    const padTop = NAV_TOP_RESERVE;
    const padRight = editing ? EDITOR_RIGHT_RESERVE : SIDE_PAD;
    const padBottom = SIDE_PAD;

    const vw = window.innerWidth || STAGE_W;
    const vh = window.innerHeight || STAGE_H;
    const availW = Math.max(320, vw - padLeft - padRight);
    const availH = Math.max(180, vh - padTop - padBottom);

    const scale = Math.min(availW / STAGE_W, availH / STAGE_H);
    const offsetLeft = Math.round(padLeft + (availW - STAGE_W * scale) / 2);
    const offsetTop = Math.round(padTop + (availH - STAGE_H * scale) / 2);

    stage.style.left = `${offsetLeft}px`;
    stage.style.top = `${offsetTop}px`;
    stage.style.transform = `scale(${scale})`;

    const changed = _lastEditingState !== null && _lastEditingState !== editing;
    _lastEditingState = editing;

    if (notifyEditor || changed) {
      _dispatchingResize = true;
      try {
        window.dispatchEvent(new Event("resize"));
      } finally {
        _dispatchingResize = false;
      }
    }
  }

  function attachHostObserver(host) {
    if (!host || _observedHost === host) return;
    _observedHost = host;
    const attrObserver = new MutationObserver(() => {
      fitStage({ notifyEditor: true });
    });
    attrObserver.observe(host, { attributes: true, attributeFilter: ["style"] });
    fitStage({ notifyEditor: true });
  }

  function setupObservers() {
    window.addEventListener("resize", () => {
      if (_dispatchingResize) return;
      fitStage();
    });

    window.addEventListener("keydown", (e) => {
      if (e.altKey && e.key && e.key.toLowerCase() === "e") {
        requestAnimationFrame(() => fitStage({ notifyEditor: true }));
      }
    });

    if (document.body) {
      const existing = document.getElementById("vls-root-host");
      if (existing) attachHostObserver(existing);

      const bodyObserver = new MutationObserver(() => {
        const host = document.getElementById("vls-root-host");
        if (host && _observedHost !== host) {
          attachHostObserver(host);
        }
      });
      bodyObserver.observe(document.body, { childList: true });
    }
  }

  /* ------------------------------------------------------------------------
     Static Renderer 1: Single-Frame 3D Isometric Prism Wave (iso-canvas.js)
     ------------------------------------------------------------------------ */
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function mixHex(hexA, hexB, t) {
    const a = parseInt(hexA.slice(1), 16);
    const b = parseInt(hexB.slice(1), 16);
    const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, t));
    const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, t));
    const bl = Math.round(lerp(a & 255, b & 255, t));
    return `rgb(${r},${g},${bl})`;
  }

  function buildIsoShades(theme) {
    const levels = 16;
    const top = [];
    const left = [];
    const right = [];
    const isLight = theme === "light";

    const topLo = isLight ? "#E7E5E0" : "#232429";
    const topHi = isLight ? "#FFFFFF" : "#4F5055";
    const leftLo = isLight ? "#DCDAD4" : "#1B1C20";
    const leftHi = isLight ? "#ECEAE5" : "#2C2D33";
    const rightLo = isLight ? "#CCCAC4" : "#141418";
    const rightHi = isLight ? "#DFDDD7" : "#222328";

    for (let i = 0; i < levels; i += 1) {
      const t = i / (levels - 1);
      top.push(mixHex(topLo, topHi, t));
      left.push(mixHex(leftLo, leftHi, t));
      right.push(mixHex(rightLo, rightHi, t));
    }

    return {
      bg: isLight ? "#EDEBE7" : "#141316",
      edge: isLight ? "rgba(20, 19, 22, 0.08)" : "rgba(255, 255, 255, 0.055)",
      top,
      left,
      right,
      levels,
    };
  }

  function renderStaticIsoCanvas() {
    const canvases = Array.from(
      new Set([
        ...document.querySelectorAll("canvas[data-static-iso]"),
        ...document.querySelectorAll("canvas#iso-canvas"),
      ])
    );
    if (!canvases.length) return;

    const LUT_SIZE = 1024;
    const LUT_MASK = LUT_SIZE - 1;
    const TAU = Math.PI * 2;
    const LUT_SCALE = LUT_SIZE / TAU;
    const SIN_LUT = new Float32Array(LUT_SIZE);
    for (let i = 0; i < LUT_SIZE; i += 1) {
      SIN_LUT[i] = Math.sin((i / LUT_SIZE) * TAU);
    }

    canvases.forEach((canvas) => {
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return;

      const width = STAGE_W;
      const height = STAGE_H;
      canvas.width = width;
      canvas.height = height;
      ctx.imageSmoothingEnabled = false;

      const theme =
        canvas.dataset.theme ||
        document.documentElement.dataset.theme ||
        (document.body && document.body.dataset.theme) ||
        "dark";
      const pal = buildIsoShades(theme);
      const parsedPhase = parseFloat(canvas.dataset.phase);
      const phase = Number.isFinite(parsedPhase) ? parsedPhase : 0.65;
      const phaseB = phase * 0.72;

      const tileW = Math.max(58, Math.min(106, Math.round(width * 0.054)));
      const tileH = Math.round(tileW * 0.54);
      const baseDepth = 18;
      const amp = 12;

      const halfTileW = tileW * 0.5;
      const halfTileH = tileH * 0.5;
      const maxDepth = baseDepth + amp * 0.55;
      const sw = Math.ceil(tileW + 4);
      const sh = Math.ceil(tileH + maxDepth + 4);

      const x0 = sw * 0.5;
      const xL = x0 - halfTileW;
      const xR = x0 + halfTileW;
      const yT = 2;
      const yM = yT + halfTileH;
      const yB = yM + halfTileH;

      const sprites = new Array(pal.levels);
      for (let idx = 0; idx < pal.levels; idx += 1) {
        const sp = document.createElement("canvas");
        sp.width = sw;
        sp.height = sh;
        const octx = sp.getContext("2d");
        octx.strokeStyle = pal.edge;
        octx.lineWidth = 0.8;

        const norm = idx / (pal.levels - 1);
        const lift = (norm - 0.5) * 2 * amp;
        const depth = baseDepth + Math.max(0, lift * 0.55);

        octx.fillStyle = pal.left[idx];
        octx.beginPath();
        octx.moveTo(xL, yM);
        octx.lineTo(x0, yB);
        octx.lineTo(x0, yB + depth);
        octx.lineTo(xL, yM + depth);
        octx.closePath();
        octx.fill();

        octx.fillStyle = pal.right[idx];
        octx.beginPath();
        octx.moveTo(x0, yB);
        octx.lineTo(xR, yM);
        octx.lineTo(xR, yM + depth);
        octx.lineTo(x0, yB + depth);
        octx.closePath();
        octx.fill();

        octx.fillStyle = pal.top[idx];
        octx.beginPath();
        octx.moveTo(x0, yT);
        octx.lineTo(xR, yM);
        octx.lineTo(x0, yB);
        octx.lineTo(xL, yM);
        octx.closePath();
        octx.fill();
        octx.stroke();

        sprites[idx] = sp;
      }

      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, width, height);

      const colsSpan = Math.ceil(width / tileW + height / tileH) + 6;
      const originX = width * 0.5;
      const originY = -height * 0.35;
      const spriteHalfW = sw * 0.5;
      const levelsMinusOne = pal.levels - 1;

      for (let sum = -4; sum <= colsSpan * 2; sum += 1) {
        for (let col = -colsSpan; col <= colsSpan; col += 1) {
          const row = sum - col;
          const cx = (col - row) * halfTileW + originX;
          const cy = (col + row) * halfTileH + originY;

          if (
            cx < -halfTileW ||
            cx > width + halfTileW ||
            cy < -tileH * 1.4 ||
            cy > height + tileH * 1.8
          ) {
            continue;
          }

          const wa = col * 0.42 - row * 0.24;
          const wb = col * 0.19 + row * 0.31;
          const idxA = (((wa - phase) * LUT_SCALE) | 0) & LUT_MASK;
          const idxB = (((wb - phaseB) * LUT_SCALE) | 0) & LUT_MASK;
          const norm = (SIN_LUT[idxA] * 0.72 + SIN_LUT[idxB] * 0.28 + 1) * 0.5;
          const spriteIdx = Math.max(0, Math.min(levelsMinusOne, (norm * levelsMinusOne) | 0));
          const lift = (norm - 0.5) * 2 * amp;

          const dx = (cx - spriteHalfW + 0.5) | 0;
          const dy = (cy - lift - halfTileH - 2 + 0.5) | 0;
          ctx.drawImage(sprites[spriteIdx], dx, dy, sw, sh);
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Static Renderer 2: Deterministic Archive Barcode (main.js)
     ------------------------------------------------------------------------ */
  function renderStaticBarcodes() {
    const svgs = Array.from(
      new Set([
        ...document.querySelectorAll("svg[data-static-barcode]"),
        ...document.querySelectorAll("svg#archive-barcode-svg"),
      ])
    );
    svgs.forEach((svgEl) => {
      if (!svgEl.hasAttribute("data-static-barcode") && svgEl.children.length > 0) {
        return;
      }
      if (!svgEl.getAttribute("viewBox")) {
        svgEl.setAttribute("viewBox", "0 0 220 26");
      }
      const seedText =
        svgEl.getAttribute("data-static-barcode") || "OP-01-User-UBUNTU-26.04";
      let hash = 2166136261;
      for (let i = 0; i < seedText.length; i += 1) {
        hash ^= seedText.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }

      const rects = [];
      let x = 2;
      while (x < 214) {
        hash = Math.imul(hash ^ (x + 17), 16777619);
        const barW = ((hash >>> 0) % 3) + 1.4;
        const gap = ((hash >>> 4) % 3) + 1.5;
        const tall = (hash >>> 8) % 5 === 0 ? 24 : 18;
        rects.push(
          `<rect x="${x.toFixed(1)}" y="1" width="${barW.toFixed(1)}" height="${tall}" />`
        );
        x += barW + gap;
      }
      svgEl.innerHTML = rects.join("");
    });
  }

  /* ------------------------------------------------------------------------
     Static Renderer 3: Deterministic 16x8 Hexadecimal Matrix (hex-stream.js)
     ------------------------------------------------------------------------ */
  function renderStaticHexMatrices() {
    const mounts = Array.from(
      new Set([
        ...document.querySelectorAll("[data-static-hex-matrix]"),
        ...document.querySelectorAll("#hex-stream-mount.is-visible"),
      ])
    );
    if (!mounts.length) return;

    const HEX_CHARS = "0123456789ABCDEF";
    const TOTAL_CELLS = 16 * 8;

    mounts.forEach((mountEl) => {
      const explicitHook = mountEl.hasAttribute("data-static-hex-matrix");
      if (!explicitHook && mountEl.children.length > 0) return;
      const seedStr =
        mountEl.getAttribute("data-static-hex-matrix") || "UBUNTU-HEX-2604";
      let state = 2166136261;
      for (let i = 0; i < seedStr.length; i += 1) {
        state ^= seedStr.charCodeAt(i);
        state = Math.imul(state, 16777619);
      }

      const nextRand = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const frag = document.createDocumentFragment();
      for (let i = 0; i < TOTAL_CELLS; i += 1) {
        const span = document.createElement("span");
        const hi = HEX_CHARS[(nextRand() * 16) | 0];
        const lo = HEX_CHARS[(nextRand() * 16) | 0];
        const isHot = nextRand() < 0.14;
        span.className = isHot ? "hex-cell is-hot" : "hex-cell";
        span.textContent = hi + lo;
        frag.appendChild(span);
      }
      if (explicitHook) {
        mountEl.classList.add("is-visible");
      }
      mountEl.replaceChildren(frag);
    });
  }

  function init() {
    fitStage();
    setupObservers();
    renderStaticIsoCanvas();
    renderStaticBarcodes();
    renderStaticHexMatrices();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
