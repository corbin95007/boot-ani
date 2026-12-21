import { requestRaf, cancelRaf } from '../../js/raf-registry.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixHex(hexA, hexB, t) {
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerp(a & 255, b & 255, t));
  return `rgb(${r},${g},${bl})`;
}

const LUT_SIZE = 1024;
const LUT_MASK = LUT_SIZE - 1;
const TAU = Math.PI * 2;
const LUT_SCALE = LUT_SIZE / TAU;
const SIN_LUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i += 1) {
  SIN_LUT[i] = Math.sin((i / LUT_SIZE) * TAU);
}

const PHASE_SAMPLES = 512;
const BASE_PHASE_SPEED = 0.90;

function velocityProfileFull(t) {
  // Ramp up during Shot 01 -> 02 ignition
  const bootRamp = lerp(0.15, 1.0, smoothstep(0.0, 0.85, t));
  // Slash impact surge at 2.25s (Ref 2/3 energy impulse)
  const slashDist = (t - 2.25) / 0.28;
  const slashImpulse = 1.40 * Math.exp(-(slashDist * slashDist));
  // Subtle coaxial lock pulse near 5.08s
  const lockDist = (t - 5.08) / 0.24;
  const lockImpulse = 0.30 * Math.exp(-(lockDist * lockDist));
  // Silence drop before welcome release (6.72 -> 6.98s)
  const dropFade = smoothstep(6.70, 6.86, t);
  const welcomeRecover = smoothstep(6.98, 7.36, t);
  const dropFactor = lerp(1.0, 0.22, dropFade) + 0.16 * welcomeRecover;
  return (bootRamp + slashImpulse + lockImpulse) * (t < 6.70 ? 1.0 : dropFactor);
}

function velocityProfileFast(t) {
  const bootRamp = lerp(0.25, 1.0, smoothstep(0.0, 0.45, t));
  const slashDist = (t - 1.24) / 0.18;
  const slashImpulse = 1.25 * Math.exp(-(slashDist * slashDist));
  const lockDist = (t - 2.08) / 0.16;
  const lockImpulse = 0.25 * Math.exp(-(lockDist * lockDist));
  const dropFade = smoothstep(2.74, 2.86, t);
  const welcomeRecover = smoothstep(2.96, 3.22, t);
  const dropFactor = lerp(1.0, 0.22, dropFade) + 0.18 * welcomeRecover;
  return (bootRamp + slashImpulse + lockImpulse) * (t < 2.74 ? 1.0 : dropFactor);
}

function buildPhaseIntegralLut(duration, velocityFn) {
  const lut = new Float32Array(PHASE_SAMPLES + 1);
  const dt = duration / PHASE_SAMPLES;
  lut[0] = 0.65;
  for (let i = 1; i <= PHASE_SAMPLES; i += 1) {
    const t0 = (i - 1) * dt;
    const t1 = i * dt;
    const vMid = velocityFn((t0 + t1) * 0.5) * BASE_PHASE_SPEED;
    lut[i] = lut[i - 1] + vMid * dt;
  }
  return { duration, dt, lut };
}

const PHASE_LUTS = {
  full: buildPhaseIntegralLut(8.60, velocityProfileFull),
  fast: buildPhaseIntegralLut(3.80, velocityProfileFast)
};

function sampleIntegralPhase(t, mode = 'full') {
  const table = mode === 'fast' ? PHASE_LUTS.fast : PHASE_LUTS.full;
  const time = Math.max(0, Number(t) || 0);
  if (time <= table.duration) {
    const f = time / table.dt;
    const idx = Math.min(PHASE_SAMPLES - 1, f | 0);
    const frac = f - idx;
    return lerp(table.lut[idx], table.lut[idx + 1], frac);
  }
  const extra = time - table.duration;
  const tailSpeed = (mode === 'fast' ? 0.40 : 0.38) * BASE_PHASE_SPEED;
  return table.lut[PHASE_SAMPLES] + extra * tailSpeed;
}

function buildDarkPalette() {
  const levels = 16;
  const top = [];
  const left = [];
  const right = [];

  const topLo = '#232429';
  const topHi = '#4F5055';
  const leftLo = '#1B1C20';
  const leftHi = '#2C2D33';
  const rightLo = '#141418';
  const rightHi = '#222328';

  for (let i = 0; i < levels; i += 1) {
    const t = i / (levels - 1);
    top.push(mixHex(topLo, topHi, t));
    left.push(mixHex(leftLo, leftHi, t));
    right.push(mixHex(rightLo, rightHi, t));
  }

  return {
    bg: '#141316',
    edge: 'rgba(255, 255, 255, 0.055)',
    top,
    left,
    right,
    levels
  };
}

function buildLightPalette() {
  const levels = 16;
  const top = [];
  const left = [];
  const right = [];

  const topLo = '#E4E7EC';
  const topHi = '#FFFFFF';
  const leftLo = '#CFD4DD';
  const leftHi = '#E3E7EE';
  const rightLo = '#BCC2CC';
  const rightHi = '#D2D7E0';

  for (let i = 0; i < levels; i += 1) {
    const t = i / (levels - 1);
    top.push(mixHex(topLo, topHi, t));
    left.push(mixHex(leftLo, leftHi, t));
    right.push(mixHex(rightLo, rightHi, t));
  }

  return {
    bg: '#F1F2F4',
    edge: 'rgba(20, 19, 22, 0.085)',
    top,
    left,
    right,
    levels
  };
}

function detectThemeMode() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement?.dataset?.theme === 'light' ? 'light' : 'dark';
}

class V3IsoWaveRenderer {
  constructor() {
    this._canvas = null;
    this._ctx = null;
    this._width = 0;
    this._height = 0;
    this._dpr = 1;
    this._theme = detectThemeMode();
    this._palette = this._theme === 'light' ? buildLightPalette() : buildDarkPalette();

    this._phase = 0.65;
    this._lastRenderedPhase = null;
    this._rafId = null;
    this._lastTs = 0;
    this._speedMult = 1.0;
    this._externalDriven = true;

    this._resizeTimer = null;
    this._onResizeBound = () => this._handleResizeDebounced();
    this._resizeBound = false;
    this._themeObserver = null;

    this._tileW = 104;
    this._tileH = 56;
    this._baseDepth = 18;
    this._amp = 12;

    this._gridCount = 0;
    this._gridCx = new Float32Array(0);
    this._gridCy = new Float32Array(0);
    this._gridWaveA0 = new Float32Array(0);
    this._gridWaveB0 = new Float32Array(0);

    this._sprites = null;
    this._spriteW = 0;
    this._spriteH = 0;
  }

  refreshTheme(force = false) {
    const nextTheme = detectThemeMode();
    if (!force && nextTheme === this._theme) return;
    this._theme = nextTheme;
    this._palette = nextTheme === 'light' ? buildLightPalette() : buildDarkPalette();
    this._sprites = null;
    const prevPhase = this._lastRenderedPhase;
    this._lastRenderedPhase = null;
    if (this._ctx) {
      if (prevPhase !== null) {
        this.renderPhase(prevPhase);
      } else {
        this.clear();
      }
    }
  }

  init(canvasEl) {
    this._canvas = canvasEl;
    this._ctx = canvasEl ? canvasEl.getContext('2d', { alpha: false }) : null;
    this.refreshTheme(true);
    this.resize();
    if (typeof window !== 'undefined' && !this._resizeBound) {
      window.addEventListener('resize', this._onResizeBound, { passive: true });
      this._resizeBound = true;
    }
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && !this._themeObserver) {
      this._themeObserver = new MutationObserver(() => this.refreshTheme());
      this._themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
      });
    }
  }

  destroy() {
    this.stop();
    if (this._resizeTimer !== null) {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = null;
    }
    if (typeof window !== 'undefined' && this._resizeBound) {
      window.removeEventListener('resize', this._onResizeBound);
      this._resizeBound = false;
    }
    if (this._themeObserver) {
      this._themeObserver.disconnect();
      this._themeObserver = null;
    }
    this._sprites = null;
  }

  _handleResizeDebounced() {
    if (this._resizeTimer !== null) clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._resizeTimer = null;
      this.resize();
      if (this._lastRenderedPhase !== null) {
        this.renderPhase(this._lastRenderedPhase);
      }
    }, 120);
  }

  resize() {
    if (!this._canvas || !this._ctx) return;
    const vw = window.innerWidth || 1920;
    const vh = window.innerHeight || 1080;
    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    this._width = vw;
    this._height = vh;

    this._canvas.width = Math.round(vw * this._dpr);
    this._canvas.height = Math.round(vh * this._dpr);
    this._ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    this._ctx.imageSmoothingEnabled = false;

    this._sprites = null;
    this._lastRenderedPhase = null;
    this._buildGrid();
  }

  setExternalDriven(flag) {
    this._externalDriven = Boolean(flag);
    if (this._externalDriven) {
      this.stop();
    }
  }

  _buildGrid() {
    const halfW = this._tileW * 0.5;
    const halfH = this._tileH * 0.5;
    const colsSpan = Math.ceil((this._width / this._tileW) + (this._height / this._tileH)) + 6;
    const originX = this._width * 0.5;
    const originY = -this._height * 0.35;

    const temp = [];
    for (let sum = -4; sum <= colsSpan * 2; sum += 1) {
      for (let col = -colsSpan; col <= colsSpan; col += 1) {
        const row = sum - col;
        const cx = (col - row) * halfW + originX;
        const cy = (col + row) * halfH + originY;

        if (
          cx < -halfW ||
          cx > this._width + halfW ||
          cy < -this._tileH * 1.4 ||
          cy > this._height + this._tileH * 1.8
        ) {
          continue;
        }
        temp.push(cx, cy, col * 0.42 - row * 0.24, col * 0.19 + row * 0.31);
      }
    }

    const count = temp.length / 4;
    this._gridCount = count;
    this._gridCx = new Float32Array(count);
    this._gridCy = new Float32Array(count);
    this._gridWaveA0 = new Float32Array(count);
    this._gridWaveB0 = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const base = i * 4;
      this._gridCx[i] = temp[base];
      this._gridCy[i] = temp[base + 1];
      this._gridWaveA0[i] = temp[base + 2];
      this._gridWaveB0[i] = temp[base + 3];
    }
  }

  _ensureSprites() {
    if (this._sprites) return this._sprites;
    const pal = this._palette;
    const levels = pal.levels;
    const halfW = this._tileW * 0.5;
    const halfH = this._tileH * 0.5;
    const maxDepth = this._baseDepth + this._amp * 0.55;

    const sw = Math.ceil(this._tileW + 4);
    const sh = Math.ceil(this._tileH + maxDepth + 4);
    const dpr = this._dpr;

    const x0 = sw * 0.5;
    const xL = x0 - halfW;
    const xR = x0 + halfW;
    const yT = 2;
    const yM = yT + halfH;
    const yB = yM + halfH;

    const sprites = new Array(levels);
    for (let idx = 0; idx < levels; idx += 1) {
      const sp = document.createElement('canvas');
      sp.width = sw * dpr;
      sp.height = sh * dpr;
      const octx = sp.getContext('2d');
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.strokeStyle = pal.edge;
      octx.lineWidth = 0.8;

      const norm = idx / (levels - 1);
      const lift = (norm - 0.5) * 2 * this._amp;
      const depth = this._baseDepth + Math.max(0, lift * 0.55);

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

    this._sprites = sprites;
    this._spriteW = sw;
    this._spriteH = sh;
    return sprites;
  }

  setSpeed(multiplier) {
    this._speedMult = Number.isFinite(multiplier) ? Math.max(0, multiplier) : 1.0;
  }

  getPhase() {
    return this._phase;
  }

  start(initialPhase = null) {
    if (initialPhase !== null) {
      this._phase = initialPhase;
    }
    // Single authoritative mode: never spawn a competing rAF while timeline drives phase
    if (this._externalDriven) {
      this.stop();
      this.renderPhase(this._phase);
      return;
    }
    if (this._rafId !== null) return;
    this._ensureSprites();
    this._lastTs = performance.now();
    this.renderPhase(this._phase);

    const tick = (now) => {
      if (this._externalDriven) {
        this._rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - this._lastTs) / 1000));
      this._lastTs = now;
      this._phase += dt * BASE_PHASE_SPEED * this._speedMult;
      this.renderPhase(this._phase);
      this._rafId = requestRaf(tick);
    };

    this._rafId = requestRaf(tick);
  }

  stop() {
    if (this._rafId !== null) {
      cancelRaf(this._rafId);
      this._rafId = null;
    }
  }

  clear() {
    this.stop();
    this._lastRenderedPhase = null;
    if (!this._ctx) return;
    this._ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    this._ctx.fillStyle = this._palette.bg;
    this._ctx.fillRect(0, 0, this._width, this._height);
  }

  renderAtTime(t, modeOrImpulse = 'full') {
    if (typeof modeOrImpulse === 'string') {
      const phase = sampleIntegralPhase(t, modeOrImpulse);
      this.renderPhase(phase);
      return phase;
    }
    const baseMode = 'full';
    const impulse = Number.isFinite(modeOrImpulse) ? modeOrImpulse : 0;
    const phase = sampleIntegralPhase(t, baseMode) + impulse;
    this.renderPhase(phase);
    return phase;
  }

  renderPhase(phase) {
    const ctx = this._ctx;
    if (!ctx) return;

    this._phase = phase;
    if (this._lastRenderedPhase !== null && Math.abs(this._lastRenderedPhase - phase) < 0.00005) {
      return;
    }
    this._lastRenderedPhase = phase;

    const pal = this._palette;
    const sprites = this._ensureSprites();
    const sw = this._spriteW;
    const sh = this._spriteH;

    const halfW = sw * 0.5;
    const halfH = this._tileH * 0.5;
    const phaseB = phase * 0.72;
    const levelsMinusOne = pal.levels - 1;
    const amp = this._amp;

    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, this._width, this._height);

    const count = this._gridCount;
    const cxArr = this._gridCx;
    const cyArr = this._gridCy;
    const waArr = this._gridWaveA0;
    const wbArr = this._gridWaveB0;

    for (let i = 0; i < count; i += 1) {
      const idxA = (((waArr[i] - phase) * LUT_SCALE) | 0) & LUT_MASK;
      const idxB = (((wbArr[i] - phaseB) * LUT_SCALE) | 0) & LUT_MASK;
      const waveA = SIN_LUT[idxA];
      const waveB = SIN_LUT[idxB];
      const norm = (waveA * 0.72 + waveB * 0.28 + 1) * 0.5;
      const idx = Math.max(0, Math.min(levelsMinusOne, (norm * levelsMinusOne) | 0));
      const lift = (norm - 0.5) * 2 * amp;

      const dx = (cxArr[i] - halfW + 0.5) | 0;
      const dy = (cyArr[i] - lift - halfH - 2 + 0.5) | 0;

      ctx.drawImage(sprites[idx], dx, dy, sw, sh);
    }
  }
}

export const v3IsoWave = new V3IsoWaveRenderer();
