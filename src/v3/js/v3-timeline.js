import { gsap } from '../../vendor/gsap/index.js';
import CustomEase from '../../vendor/gsap/CustomEase.js';
import { setChassisShotState } from './v3-dom.js?v=3.3.2';

gsap.registerPlugin(CustomEase);
CustomEase.create('rhineSnap', '0.16, 1, 0.3, 1');
CustomEase.create('rhineCut', '0.12, 0.95, 0.2, 1');
CustomEase.create('rhineCompress', '0.70, 0, 0.84, 0');
CustomEase.create('rhineExit', '0.55, 0, 1, 0.45');
CustomEase.create('rhineOrbit', '0.65, 0, 0.35, 1');

export const TIMELINE_DURATION = {
  full: 9.80,
  fast: 5.20
};

export const SHOT_SEEK_TIMES = {
  full: { 1: 0, 2: 1.50, 3: 3.60, 4: 6.70, 5: 9.00 },
  fast: { 1: 0, 2: 0.85, 3: 2.25, 4: 3.65, 5: 4.80 }
};

export const SHOT4_OFFSETS = {
  brandLockup: { x: -4.4, y: 55.2 },
  avatarHud: { x: 0, y: -15.5 },
  rightBatteryHud: { x: 0, y: 26 },
  leftStageRail: { x: 0, y: 43 }
};

const EXACT_R380_SCALE = 380 / 510; // 0.7450980392...

const SCRAMBLE_GLYPHS = '0123456789ABCDEF#/+*[]';
const HEX_CHARS = '0123456789ABCDEF';
const HEX_COLS = 16;
const HEX_ROWS = 8;
const HEX_TOTAL = HEX_COLS * HEX_ROWS;

const TITLE_IDENTITY_DEFAULT = 'IDENTITY VERIFIED';
const TITLE_SLASH_DEFAULT = 'PERMISSION MATRICES';
const TITLE_LOCK_DEFAULT = 'AUTHORIZATION COMPLETE';

const DECODE_WINDOWS = {
  full: {
    identity: [0.26, 0.60],
    slash: [2.62, 3.00],
    lock: [5.58, 5.84]
  },
  fast: {
    identity: [0.14, 0.36],
    slash: [1.54, 1.72],
    lock: [3.04, 3.18]
  }
};

function flattenTargets(input, out = []) {
  if (!input) return out;
  if (typeof input === 'string') {
    out.push(input);
    return out;
  }
  if (typeof NodeList !== 'undefined' && input instanceof NodeList) {
    for (let i = 0; i < input.length; i += 1) flattenTargets(input[i], out);
    return out;
  }
  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i += 1) flattenTargets(input[i], out);
    return out;
  }
  if (typeof input === 'object' && 'nodeType' in input) {
    out.push(input);
  }
  return out;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(u) {
  const x = 1 - clamp(u, 0, 1);
  return 1 - x * x * x;
}

function easeInOutQuad(u) {
  const x = clamp(u, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function interpolateStops(t, stops) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [t0, v0, ease] = stops[i];
    const [t1, v1] = stops[i + 1];
    if (t <= t1) {
      const raw = (t - t0) / Math.max(0.0001, t1 - t0);
      const u = ease === 'out' ? easeOutCubic(raw) : ease === 'inout' ? easeInOutQuad(raw) : raw;
      return lerp(v0, v1, u);
    }
  }
  return stops[stops.length - 1][1];
}

// Piecewise-eased loading progress — reaches 100% while top/bottom bars are still visible
const PROGRESS_STOPS_FULL = [
  [0.00, 16, 'out'],
  [0.72, 28, 'inout'],
  [1.50, 32, 'linear'],
  [2.30, 38, 'out'],
  [3.05, 58, 'inout'],
  [4.35, 76, 'linear'],
  [5.00, 88, 'out'],
  [5.30, 100, 'linear'],
  [9.80, 100, 'linear']
];

const PROGRESS_STOPS_FAST = [
  [0.00, 16, 'out'],
  [0.40, 26, 'linear'],
  [1.35, 34, 'out'],
  [1.75, 56, 'linear'],
  [2.48, 82, 'out'],
  [2.90, 100, 'linear'],
  [5.20, 100, 'linear']
];

export function computeLoadingProgress(t, mode = 'full') {
  const stops = mode === 'fast' ? PROGRESS_STOPS_FAST : PROGRESS_STOPS_FULL;
  return clamp(interpolateStops(Math.max(0, Number(t) || 0), stops), 16, 100);
}

export function shotKeyForTime(t, mode = 'full') {
  if (mode === 'fast') {
    if (t < 0.08) return '01';
    if (t < 1.52) return '02';
    if (t < 3.02) return '03';
    if (t < 4.28) return '04';
    return '05';
  }
  if (t < 0.12) return '01';
  if (t < 2.56) return '02';
  if (t < 5.54) return '03';
  if (t < 7.84) return '04';
  return '05';
}

function hash2(a, b) {
  let n = (a * 374761393 + b * 668265263) >>> 0;
  n = ((n ^ (n >>> 13)) * 1274126177) >>> 0;
  return (n ^ (n >>> 16)) >>> 0;
}

function ensureHexCells(mountEl) {
  if (!mountEl) return null;
  if (mountEl.children.length === HEX_TOTAL) return mountEl.children;
  mountEl.textContent = '';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < HEX_TOTAL; i += 1) {
    const span = document.createElement('span');
    span.className = 'hex-cell';
    frag.appendChild(span);
  }
  mountEl.appendChild(frag);
  return mountEl.children;
}

function updateHexMatrixAtTime(mountEl, t, mode = 'full') {
  if (!mountEl) return;
  const start = mode === 'fast' ? 0.42 : 0.76;
  const end = mode === 'fast' ? 1.30 : 2.24;
  if (t < start || t > end) {
    if (mountEl.dataset.hexBucket !== 'off') {
      mountEl.classList.remove('is-visible');
      mountEl.dataset.hexBucket = 'off';
    }
    return;
  }

  const bucket = Math.floor((t - start) / 0.16);
  const bucketKey = `${mode}:${bucket}`;
  if (mountEl.dataset.hexBucket === bucketKey) return;
  mountEl.dataset.hexBucket = bucketKey;

  const cells = ensureHexCells(mountEl);
  if (!cells) return;
  mountEl.classList.add('is-visible');

  for (let i = 0; i < HEX_TOTAL; i += 1) {
    const h = hash2(i + 17, bucket + 3);
    const seed = (h & 3) === 0 ? h : hash2(i + 17, 1);
    const ch = `${HEX_CHARS[seed & 15]}${HEX_CHARS[(seed >>> 4) & 15]}`;
    const cell = cells[i];
    cell.textContent = ch;
    const isHot = ((seed >>> 8) & 15) === 0;
    cell.classList.toggle('is-hot', isHot);
  }
}

function renderScrambleText(el, finalText, progress) {
  if (!el) return;
  if (progress >= 0.999 || progress <= 0.001) {
    if (el.textContent !== finalText) el.textContent = finalText;
    return;
  }
  const len = finalText.length;
  const lockedCount = Math.floor(progress * len);
  const frameSeed = Math.floor(progress * 24);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    const ch = finalText[i];
    if (ch === ' ' || ch === '/' || ch === '-') {
      out += ch;
    } else if (i < lockedCount) {
      out += ch;
    } else {
      const idx = hash2(i + 5, frameSeed + 11) % SCRAMBLE_GLYPHS.length;
      out += SCRAMBLE_GLYPHS[idx];
    }
  }
  if (el.textContent !== out) el.textContent = out;
}

function syncDecodeText(el, defaultText, time, windowRange) {
  if (!el) return;
  const orig = el.dataset.origText || el.textContent || defaultText;
  if (!el.dataset.origText) el.dataset.origText = orig;
  const [t0, t1] = windowRange;
  if (time <= t0 || time >= t1) {
    if (el.textContent !== orig) el.textContent = orig;
    return;
  }
  const p = clamp((time - t0) / Math.max(0.0001, t1 - t0), 0, 1);
  renderScrambleText(el, orig, p);
}

function resolveMode(modeOrK) {
  if (modeOrK === 'fast' || modeOrK === 'full') return modeOrK;
  if (typeof modeOrK === 'number' && modeOrK < 0.75) return 'fast';
  return 'full';
}

export function syncStateAtTime(t, dom, modeOrK = 'full', isoWave = null) {
  if (!dom) return;
  const mode = resolveMode(modeOrK);
  const time = Math.max(0, Number(t) || 0);
  const shotKey = shotKeyForTime(time, mode);

  if (dom.body?.dataset?.shot !== shotKey) {
    setChassisShotState(dom, shotKey);
  } else {
    const isShot4 = shotKey === '04';
    if (dom.shot4WhiteAnchors) {
      dom.shot4WhiteAnchors.forEach((el) => {
        if (el) el.classList.toggle('is-shot4-white', isShot4);
      });
    }
  }

  if (dom.blueprintLayer) {
    const isCue = shotKey === '02' || shotKey === '03' || shotKey === '04';
    dom.blueprintLayer.classList.toggle('is-cue-brackets', isCue);
    dom.blueprintLayer.classList.toggle('is-shot5-neutral', shotKey === '05');
  }

  // Deterministic loading bar & numeric readout from t
  const pct = computeLoadingProgress(time, mode);
  const pctInt = Math.round(pct);
  const pctText = String(pctInt).padStart(3, '0');
  if (dom.loadingPctNum && dom.loadingPctNum.textContent !== pctText) {
    dom.loadingPctNum.textContent = pctText;
  }
  const frac = pct / 100;
  if (dom.loadingRailFill) gsap.set(dom.loadingRailFill, { scaleX: frac, transformOrigin: 'left center' });
  if (dom.loadingCursorCarrier) gsap.set(dom.loadingCursorCarrier, { xPercent: pct - 100 });
  if (dom.footerCenterFill) gsap.set(dom.footerCenterFill, { scaleX: frac, transformOrigin: 'left center' });

  // Deterministic text decode synced directly to t (works identically on live play & seek(t, true))
  const win = DECODE_WINDOWS[mode];
  const isReduced = dom.body?.dataset?.reducedMotion === 'true';
  if (!isReduced) {
    if (dom.identityBand) {
      syncDecodeText(dom.identityBand.querySelector('.band-title-en'), TITLE_IDENTITY_DEFAULT, time, win.identity);
    }
    if (dom.diagonalSlashBand) {
      syncDecodeText(dom.diagonalSlashBand.querySelector('.slash-title-en'), TITLE_SLASH_DEFAULT, time, win.slash);
    }
    if (dom.coaxialLockBanner) {
      syncDecodeText(dom.coaxialLockBanner.querySelector('.lock-banner-title'), TITLE_LOCK_DEFAULT, time, win.lock);
    }
  }

  // Transient 16x8 monospace hex matrix burst during Shot 02 hold
  updateHexMatrixAtTime(dom.hexStreamMount, time, mode);

  // Single authoritative isoWave render driven deterministically from t
  if (isoWave) {
    if (typeof isoWave.renderAtTime === 'function') {
      isoWave.renderAtTime(time, mode);
    } else if (typeof isoWave.renderPhase === 'function') {
      isoWave.renderPhase(time);
    }
  }
}

function getSolidDrawPaths(containerEl, excludeSelector = null, excludeIds = null) {
  if (!containerEl) return [];
  const candidates = containerEl.querySelectorAll('circle[pathLength="1"], path[pathLength="1"], polygon[pathLength="1"], line[pathLength="1"]');
  const solid = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (el.getAttribute('stroke-dasharray')) continue;
    if (excludeSelector && el.closest(excludeSelector)) continue;
    if (excludeIds && el.id && excludeIds.has(el.id)) continue;
    solid.push(el);
  }
  return solid;
}

function resetDrawPaths(paths) {
  if (!paths || !paths.length) return;
  for (let i = 0; i < paths.length; i += 1) {
    paths[i].style.strokeDasharray = '';
    paths[i].style.strokeDashoffset = '';
  }
}

function primeDrawPaths(paths) {
  if (!paths || !paths.length) return;
  for (let i = 0; i < paths.length; i += 1) {
    if (paths[i].getAttribute('pathLength') !== '1') {
      paths[i].setAttribute('pathLength', '1');
    }
    paths[i].style.strokeDasharray = '1 1';
    paths[i].style.strokeDashoffset = '1';
  }
}

function addCometTween(tl, pathEl, startAt, dur, opts = {}) {
  if (!pathEl) return;
  const { len = 0.28, ease = 'rhineOrbit', peakAlpha = 1 } = opts;
  const dash = `${len} 1.5`;
  tl.fromTo(
    pathEl,
    { attr: { 'stroke-dasharray': dash, 'stroke-dashoffset': len }, autoAlpha: peakAlpha },
    {
      attr: { 'stroke-dasharray': dash, 'stroke-dashoffset': -1.0 },
      autoAlpha: 0,
      duration: dur,
      ease,
      immediateRender: false
    },
    startAt
  );
}

function addDrawFlashPath(tl, pathEl, startAt, drawDur, fadeDur, peakAlpha = 0.92, ease = 'rhineSnap') {
  if (!pathEl) return;
  tl.fromTo(
    pathEl,
    { attr: { 'stroke-dasharray': '1 1', 'stroke-dashoffset': 1 }, autoAlpha: peakAlpha },
    {
      attr: { 'stroke-dasharray': '1 1', 'stroke-dashoffset': 0 },
      autoAlpha: peakAlpha,
      duration: drawDur,
      ease,
      immediateRender: false
    },
    startAt
  ).to(
    pathEl,
    { autoAlpha: 0, duration: fadeDur, ease: 'power2.out' },
    startAt + Math.max(0.04, drawDur * 0.68)
  );
}

function addRingRipple(tl, el, svgOrigin, startAt, dur, scaleFrom = 0.9, scaleTo = 1.65, peakAlpha = 0.85) {
  if (!el) return;
  tl.fromTo(
    el,
    { scale: scaleFrom, autoAlpha: peakAlpha, svgOrigin },
    { scale: scaleTo, autoAlpha: 0, svgOrigin, duration: dur, ease: 'power2.out', immediateRender: false },
    startAt
  );
}

function addSheenSweep(tl, el, startAt, dur, fromX, toX, peakAlpha = 0.92) {
  if (!el) return;
  tl.fromTo(
    el,
    { x: fromX, skewX: -18, autoAlpha: 0 },
    {
      immediateRender: false,
      keyframes: [
        { x: lerp(fromX, toX, 0.14), skewX: -18, autoAlpha: peakAlpha, duration: dur * 0.16, ease: 'power1.in' },
        { x: lerp(fromX, toX, 0.86), skewX: -18, autoAlpha: peakAlpha * 0.82, duration: dur * 0.68, ease: 'none' },
        { x: toX, skewX: -18, autoAlpha: 0, duration: dur * 0.16, ease: 'power1.out' }
      ]
    },
    startAt
  );
}

function addEdgeGlintSweep(tl, el, startAt, dur, fromX, toX, peakAlpha = 0.94) {
  if (!el) return;
  tl.fromTo(
    el,
    { x: fromX, skewX: 0, autoAlpha: 0 },
    {
      immediateRender: false,
      keyframes: [
        { x: lerp(fromX, toX, 0.15), skewX: 0, autoAlpha: peakAlpha, duration: dur * 0.18, ease: 'power1.in' },
        { x: lerp(fromX, toX, 0.85), skewX: 0, autoAlpha: peakAlpha * 0.86, duration: dur * 0.64, ease: 'none' },
        { x: toX, skewX: 0, autoAlpha: 0, duration: dur * 0.18, ease: 'power1.out' }
      ]
    },
    startAt
  );
}

function addAxisGlintSweep(tl, el, startAt, dur, fromX, toX, peakAlpha = 0.96) {
  if (!el) return;
  tl.fromTo(
    el,
    { x: fromX, skewX: 0, autoAlpha: 0 },
    {
      immediateRender: false,
      keyframes: [
        { x: lerp(fromX, toX, 0.16), skewX: 0, autoAlpha: peakAlpha, duration: dur * 0.18, ease: 'power1.in' },
        { x: lerp(fromX, toX, 0.84), skewX: 0, autoAlpha: peakAlpha * 0.88, duration: dur * 0.64, ease: 'none' },
        { x: toX, skewX: 0, autoAlpha: 0, duration: dur * 0.18, ease: 'power1.out' }
      ]
    },
    startAt
  );
}

function addChromaticPulse(tl, el, startAt, dur = 0.12, peakAlpha = 0.32) {
  if (!el) return;
  tl.fromTo(
    el,
    { autoAlpha: 0 },
    {
      immediateRender: false,
      keyframes: [
        { autoAlpha: peakAlpha, duration: dur * 0.32, ease: 'none' },
        { autoAlpha: 0, duration: dur * 0.68, ease: 'power2.out' }
      ]
    },
    startAt
  );
}

function getTimelineColors() {
  const isLight = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light';
  return isLight
    ? {
        bannerBg: '#18181D',
        squareBg: '#141316',
        nodeStandbyFill: '#ECEEF1',
        nodeStandbyStroke: 'rgba(20, 19, 22, 0.56)',
        nodeActiveStroke: '#141316',
        accent: '#E95420'
      }
    : {
        bannerBg: '#EFEADF',
        squareBg: '#FFFFFF',
        nodeStandbyFill: '#111114',
        nodeStandbyStroke: 'rgba(242, 243, 245, 0.56)',
        nodeActiveStroke: '#F2F3F5',
        accent: '#E95420'
      };
}

export function buildAuthSuccessMaster(dom, opts = {}) {
  const { mode = 'full', reducedMotion = false, audio = null, isoWave = null, onComplete = null } = opts;
  const resolvedMode = mode === 'fast' ? 'fast' : 'full';
  const tc = getTimelineColors();
  let isScrubbing = false;
  if (dom?.body) dom.body.dataset.reducedMotion = reducedMotion ? 'true' : 'false';

  const identityTitleEl = dom.identityBand ? dom.identityBand.querySelector('.band-title-en') : null;
  const identityTitleOrig = identityTitleEl ? (identityTitleEl.dataset.origText || identityTitleEl.textContent || TITLE_IDENTITY_DEFAULT) : TITLE_IDENTITY_DEFAULT;
  if (identityTitleEl && !identityTitleEl.dataset.origText) identityTitleEl.dataset.origText = identityTitleOrig;

  const slashTitleEl = dom.diagonalSlashBand ? dom.diagonalSlashBand.querySelector('.slash-title-en') : null;
  const slashTitleOrig = slashTitleEl ? (slashTitleEl.dataset.origText || slashTitleEl.textContent || TITLE_SLASH_DEFAULT) : TITLE_SLASH_DEFAULT;
  if (slashTitleEl && !slashTitleEl.dataset.origText) slashTitleEl.dataset.origText = slashTitleOrig;

  const lockBannerTitleEl = dom.coaxialLockBanner ? dom.coaxialLockBanner.querySelector('.lock-banner-title') : null;
  const lockBannerTitleOrig = lockBannerTitleEl ? (lockBannerTitleEl.dataset.origText || lockBannerTitleEl.textContent || TITLE_LOCK_DEFAULT) : TITLE_LOCK_DEFAULT;
  if (lockBannerTitleEl && !lockBannerTitleEl.dataset.origText) lockBannerTitleEl.dataset.origText = lockBannerTitleOrig;

  const welcomeWordmarkEl = dom.welcomeAxialStage ? dom.welcomeAxialStage.querySelector('.welcome-wordmark') : null;

  const identityChildren = dom.identityBand
    ? flattenTargets(dom.identityBand.querySelectorAll('.band-col-emblem, .band-eyebrow, .band-title-row, .band-telemetry-strip, .band-waveform-row, .band-col-env'))
    : [];
  const slashChildren = dom.diagonalSlashBand
    ? flattenTargets(dom.diagonalSlashBand.querySelectorAll('.slash-title-stack, .slash-notch-tag, .slash-rail-top, .slash-rail-bottom, .slash-notch-cut'))
    : [];
  const lockBannerRails = dom.coaxialLockBanner
    ? flattenTargets(dom.coaxialLockBanner.querySelectorAll('.lock-banner-rail-top, .lock-banner-rail-bottom'))
    : [];
  const lockBannerAccents = dom.coaxialLockBanner
    ? flattenTargets(dom.coaxialLockBanner.querySelectorAll('.lock-bar-accent-l, .lock-bar-accent-r'))
    : [];
  const lockBannerInner = flattenTargets([
    lockBannerTitleEl,
    lockBannerAccents,
    dom.lockChevronLeft,
    dom.lockChevronRight,
    lockBannerRails,
    dom.lockBannerCnStrip
  ]);

  const diagNode3Core = dom.diagNode3 ? dom.diagNode3.querySelector('circle:nth-child(2)') : null;
  const diagNode3Ring = dom.diagNode3 ? dom.diagNode3.querySelector('circle:nth-child(1)') : null;
  const diagSpokeLines = dom.diagSpokes ? flattenTargets(dom.diagSpokes.querySelectorAll('line')) : [];
  const coaxSpokeLines = dom.coaxAstroInner ? flattenTargets(dom.coaxAstroInner.querySelectorAll('line')) : [];

  const rulerS2SolidPaths = getSolidDrawPaths(dom.emblemRulerS2);
  const diagRingOuter = dom.diagRingOuter || null;
  const diagRingMid = dom.diagRingMid || null;
  const diagExplicitIds = new Set(['diag-ring-outer', 'diag-ring-mid']);
  const diagSolidPaths = getSolidDrawPaths(dom.diagonalAstrolabeStage, '#diag-spokes', diagExplicitIds);

  // Exclude #coax-ring-outer so it stays a complete 360° circle for the exact r=380.0px Beat 2 handoff!
  const coaxHexPoly = dom.coaxHexPoly || null;
  const coaxRingInnerDash = dom.coaxRingInnerDash || null;
  const coaxExplicitIds = new Set(['coax-ring-outer', 'coax-hex-poly', 'coax-ring-inner-dash']);
  const coaxSolidPaths = getSolidDrawPaths(dom.coaxialAstrolabeStage, '#coax-astro-inner', coaxExplicitIds);

  const allDrawPaths = flattenTargets([
    rulerS2SolidPaths,
    diagRingOuter,
    diagRingMid,
    diagSolidPaths,
    diagSpokeLines,
    coaxHexPoly,
    coaxRingInnerDash,
    coaxSolidPaths,
    coaxSpokeLines
  ]);

  const conduitT23Spokes = flattenTargets([
    dom.conduitT23Spoke1,
    dom.conduitT23Spoke2,
    dom.conduitT23Spoke3
  ]);

  const conduitPaths = flattenTargets([
    dom.conduitT12ArcGlow,
    dom.conduitT12ArcCore,
    dom.conduitT12BarGuide,
    dom.conduitT23CoreArc,
    conduitT23Spokes,
    dom.conduitT23Surge1,
    dom.conduitT23Surge2,
    dom.conduitT23Surge3,
    dom.conduitS3ChargeArc1,
    dom.conduitS3ChargeArc2,
    dom.conduitT34NodeArc1,
    dom.conduitT34NodeArc2,
    dom.conduitT34NodeArc3,
    dom.conduitT34CrossH,
    dom.conduitT34CrossV,
    dom.conduitT45Converge1,
    dom.conduitT45Converge2,
    dom.conduitT45Converge3
  ]);

  const conduitRings = flattenTargets([
    dom.conduitT12Ripple,
    dom.conduitS3Node3Ring,
    dom.conduitT34ApertureRing,
    dom.conduitT45NodeHalo
  ]);

  const sheenBars = flattenTargets([
    dom.vfxSheenIdentity,
    dom.vfxSheenSlash,
    dom.vfxSheenLock
  ]);

  const edgeGlints = flattenTargets([
    dom.vfxSheenLockTop,
    dom.vfxSheenLockBottom
  ]);

  const shot4Anchors = flattenTargets([
    dom.brandLockup,
    dom.avatarHud,
    dom.rightBatteryHud,
    dom.leftStageRail
  ]);

  const s1AuthFold = flattenTargets([
    dom.authHeader,
    dom.authOperator,
    dom.authForm,
    dom.authSessionMeta
  ]);

  const s1BackgroundRetract = flattenTargets([
    dom.macroOrbitalArcs,
    dom.lowerDraftingGrid,
    dom.gateReticle,
    dom.stage2Controls
  ]);

  const s1BackgroundOff = flattenTargets([
    dom.macroOrbitalArcs,
    dom.lowerDraftingGrid,
    dom.gateReticle,
    dom.emblemRulerS1,
    dom.stage2Controls
  ]);

  const s2AllOff = flattenTargets([
    dom.identityBand,
    dom.avatarLinkBridge,
    dom.emblemRulerS2,
    dom.coreEmblemStage,
    dom.lowerTelemetryRule
  ]);

  const peripheralChassis = flattenTargets([
    dom.bpColLeft,
    dom.bpColRight,
    dom.brandLockup,
    dom.leftStageRail,
    dom.rightSubRail,
    dom.footerCautionStrip,
    dom.avatarHud,
    dom.rightOperatorDossier,
    dom.rightBatteryHud
  ]);

  const topBottomBars = flattenTargets([
    dom.topTelemetryBar,
    dom.footerLeft,
    dom.footerCenter,
    dom.footerRight
  ]);

  const s3AllOff = flattenTargets([
    dom.diagonalAstrolabeStage,
    dom.diagonalSlashBand,
    dom.slashEcho1,
    dom.slashEcho2
  ]);

  const s4ClearChassis = flattenTargets([
    dom.bpColLeft,
    dom.bpColRight,
    dom.rightOperatorDossier,
    dom.rightSubRail,
    dom.footerCautionStrip,
    dom.bottomLeftSquare,
    dom.brandLockup,
    dom.avatarHud,
    dom.rightBatteryHud,
    dom.leftStageRail,
    dom.topTelemetryBar,
    dom.footerLeft,
    dom.footerCenter,
    dom.footerRight,
    dom.bgWatermark
  ]);

  const diagInnerRetract = flattenTargets([
    dom.diagAstroInnerGroup,
    dom.diagAstroCore,
    dom.diagNode1,
    dom.diagNode2,
    dom.diagNode3
  ]);

  const triggerCue = (fn) => {
    if (isScrubbing || !audio || typeof fn !== 'function') return;
    if (tl.paused()) return;
    fn();
  };

  const restoreTextState = () => {
    if (identityTitleEl) identityTitleEl.textContent = identityTitleOrig;
    if (slashTitleEl) slashTitleEl.textContent = slashTitleOrig;
    if (lockBannerTitleEl) lockBannerTitleEl.textContent = lockBannerTitleOrig;
    if (welcomeWordmarkEl) {
      gsap.set(welcomeWordmarkEl, { clearProps: 'letterSpacing,textIndent,textShadow' });
    }
    if (dom.hexStreamMount) {
      dom.hexStreamMount.classList.remove('is-visible');
      dom.hexStreamMount.dataset.hexBucket = 'off';
    }
  };

  const resetTransientVfx = () => {
    if (dom.motionConduit) gsap.set(dom.motionConduit, { autoAlpha: 0 });
    if (conduitPaths.length) {
      gsap.set(conduitPaths, { autoAlpha: 0, attr: { 'stroke-dasharray': '1 1', 'stroke-dashoffset': 1 } });
    }
    if (conduitRings.length) {
      gsap.set(conduitRings, { autoAlpha: 0, scale: 1 });
    }
    if (sheenBars.length) {
      gsap.set(sheenBars, { autoAlpha: 0, x: -260, skewX: -18 });
    }
    if (edgeGlints.length) {
      gsap.set(edgeGlints, { autoAlpha: 0, x: -260, skewX: 0 });
    }
    if (dom.vfxSheenWelcome) {
      gsap.set(dom.vfxSheenWelcome, { autoAlpha: 0, x: -260, skewX: 0 });
    }
    if (dom.vfxChromaticPulse) gsap.set(dom.vfxChromaticPulse, { autoAlpha: 0 });
    // Polarity flash stays strictly hidden across the entire V3.3 timeline
    if (dom.polarityFlash) gsap.set(dom.polarityFlash, { autoAlpha: 0 });
    if (dom.slantedWipe) {
      gsap.set(dom.slantedWipe, { autoAlpha: 0, xPercent: -50, yPercent: -50, rotation: -15, x: -2600 });
    }
  };

  const tl = gsap.timeline({
    paused: true,
    onUpdate() {
      syncStateAtTime(this.time(), dom, resolvedMode, isoWave);
    },
    onComplete() {
      restoreTextState();
      if (!isScrubbing && typeof onComplete === 'function') {
        onComplete();
      }
    }
  });

  // Reset Shot 01–05 base states cleanly at t=0
  resetTransientVfx();
  if (shot4Anchors.length) gsap.set(shot4Anchors, { x: 0, y: 0 });
  if (dom.footerLeft) gsap.set(dom.footerLeft, { x: 0, y: 0, autoAlpha: 1 });
  if (dom.footerCenter) gsap.set(dom.footerCenter, { x: 0, y: 0, autoAlpha: 1 });
  if (dom.footerRight) gsap.set(dom.footerRight, { x: 0, y: 0, autoAlpha: 1 });
  if (dom.footerPart1Right) gsap.set(dom.footerPart1Right, { autoAlpha: 1 });
  if (dom.stageRailTrackDone) gsap.set(dom.stageRailTrackDone, { scaleY: 0.06, transformOrigin: 'top center' });
  if (dom.subRailCursor) gsap.set(dom.subRailCursor, { y: 0, autoAlpha: 0 });
  if (dom.coreEmblemStage) gsap.set(dom.coreEmblemStage, { x: 0, y: 0, scale: 1, rotation: 0, zIndex: 19, autoAlpha: 1 });
  if (dom.ubuntuLogoSvg) gsap.set(dom.ubuntuLogoSvg, { rotation: 0, transformOrigin: '50% 50%' });
  if (dom.emblemRulerS1) gsap.set(dom.emblemRulerS1, { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 1, transformOrigin: '50% 50%' });
  if (dom.emblemRulerS2) gsap.set(dom.emblemRulerS2, { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 0, transformOrigin: '50% 50%' });
  if (dom.identityBand) {
    gsap.set(dom.identityBand, {
      autoAlpha: 0,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPath: 'none',
      clearProps: 'backgroundColor,borderColor',
      transformOrigin: '50% 50%'
    });
  }
  if (identityChildren.length) gsap.set(identityChildren, { autoAlpha: 0, y: 8 });
  if (dom.lowerTelemetryRule) gsap.set(dom.lowerTelemetryRule, { autoAlpha: 0, clipPath: 'none' });
  if (dom.avatarLinkBridge) gsap.set(dom.avatarLinkBridge, { autoAlpha: 0, x: 0, clipPath: 'none' });
  if (dom.diagonalAstrolabeStage) gsap.set(dom.diagonalAstrolabeStage, { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 0, transformOrigin: '1120px 540px' });
  if (dom.diagAstroOuterRing) gsap.set(dom.diagAstroOuterRing, { autoAlpha: 1 });
  if (dom.diagAstroInnerGroup) gsap.set(dom.diagAstroInnerGroup, { autoAlpha: 1 });
  if (dom.diagAstroOuter) gsap.set(dom.diagAstroOuter, { autoAlpha: 1, rotation: 0, svgOrigin: '1120 540' });
  if (dom.diagAstroMid) gsap.set(dom.diagAstroMid, { autoAlpha: 0, rotation: 0, svgOrigin: '1120 540' });
  if (dom.diagAstroCore) gsap.set(dom.diagAstroCore, { autoAlpha: 0 });
  if (dom.diagNode1) gsap.set(dom.diagNode1, { autoAlpha: 0, scale: 0, svgOrigin: '988 47.38' });
  if (dom.diagNode2) gsap.set(dom.diagNode2, { autoAlpha: 0, scale: 0, svgOrigin: '1461.26 161' });
  if (dom.diagNode3) gsap.set(dom.diagNode3, { autoAlpha: 0, scale: 0.72, svgOrigin: '1486.86 894.28' });
  if (dom.coaxialAstrolabeStage) gsap.set(dom.coaxialAstrolabeStage, { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 0, transformOrigin: '960px 540px' });
  if (dom.coaxOuterMasked) gsap.set(dom.coaxOuterMasked, { rotation: 0, scale: 1, autoAlpha: 1 });
  if (dom.coaxAstroOuter) gsap.set(dom.coaxAstroOuter, { autoAlpha: 1, rotation: 0, svgOrigin: '960 540' });
  if (dom.coaxRingOuter) gsap.set(dom.coaxRingOuter, { autoAlpha: 1 });
  if (dom.coaxAstroHex) gsap.set(dom.coaxAstroHex, { autoAlpha: 0, rotation: 0, svgOrigin: '960 540' });
  if (dom.coaxAstroCore) gsap.set(dom.coaxAstroCore, { autoAlpha: 0, scale: 0.84, svgOrigin: '960 540' });
  if (dom.coaxNode1) gsap.set(dom.coaxNode1, { autoAlpha: 0, scale: 0, svgOrigin: '960 160' });
  if (dom.coaxNode2) gsap.set(dom.coaxNode2, { autoAlpha: 0, scale: 0, svgOrigin: '1289.09 730' });
  if (dom.coaxNode3) gsap.set(dom.coaxNode3, { autoAlpha: 0, scale: 0, svgOrigin: '630.91 730' });
  if (dom.bottomLeftSquare) {
    gsap.set(dom.bottomLeftSquare, { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, backgroundColor: tc.squareBg, transformOrigin: 'top left', autoAlpha: 0 });
  }
  if (dom.welcomeAxialStage) gsap.set(dom.welcomeAxialStage, { autoAlpha: 0 });
  if (dom.welcomeOperatorCorner) gsap.set(dom.welcomeOperatorCorner, { autoAlpha: 0 });
  if (dom.diagonalSlashBand) {
    gsap.set(dom.diagonalSlashBand, {
      xPercent: -50,
      yPercent: -50,
      rotation: -15,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 0.04,
      autoAlpha: 0,
      transformOrigin: '50% 50%'
    });
  }
  if (slashChildren.length) gsap.set(slashChildren, { autoAlpha: 0 });
  if (dom.slashEcho1) {
    gsap.set(dom.slashEcho1, { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, autoAlpha: 0 });
  }
  if (dom.slashEcho2) {
    gsap.set(dom.slashEcho2, { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, autoAlpha: 0 });
  }
  if (dom.coaxialLockBanner) {
    gsap.set(dom.coaxialLockBanner, {
      autoAlpha: 0,
      scaleX: 1,
      scaleY: 0.04,
      x: 0,
      y: 0,
      backgroundColor: tc.bannerBg,
      clipPath: 'none',
      transformOrigin: '50% 50%'
    });
  }
  if (lockBannerInner.length) gsap.set(lockBannerInner, { autoAlpha: 0 });
  if (dom.letterboxTop) gsap.set(dom.letterboxTop, { yPercent: -100, autoAlpha: 0 });
  if (dom.letterboxBottom) gsap.set(dom.letterboxBottom, { yPercent: 100, autoAlpha: 0 });

  // ==== REDUCED MOTION: Real Tiered Cross-Fade Timeline through Shots 02 -> 03 -> 04 -> 05 ====
  if (reducedMotion) {
    const isFast = resolvedMode === 'fast';
    const t2 = 0.0;
    const t3 = isFast ? 1.52 : 2.56;
    const t4 = isFast ? 3.02 : 5.54;
    const t5 = isFast ? 4.28 : 7.84;
    const tEnd = TIMELINE_DURATION[resolvedMode];

    tl.add('t12', t2);
    tl.add('s2Hold', isFast ? 0.40 : 0.72);
    tl.to([...s1AuthFold, ...s1BackgroundOff, dom.authOrangeBar, dom.footerPart1Right].filter(Boolean), { autoAlpha: 0, duration: 0.25 }, t2);
    tl.to(dom.isoCanvas, { autoAlpha: 0.72, duration: 0.35 }, t2);
    tl.to(dom.welcomeScrim, { autoAlpha: 1, duration: 0.35 }, t2);
    tl.to(dom.footerPart2Progress, { autoAlpha: 1, duration: 0.25 }, t2);
    if (dom.footerLeft) tl.to(dom.footerLeft, { x: -5.79, y: 22.1, duration: 0.25 }, t2);
    if (dom.footerCenter) tl.to(dom.footerCenter, { x: 216.6, y: 42.1, duration: 0.25 }, t2);
    if (dom.footerRight) tl.to(dom.footerRight, { x: 0, y: 14.81, duration: 0.25 }, t2);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.33, duration: 0.25 }, t2);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 220, autoAlpha: 1, duration: 0.25 }, t2);
    tl.set(dom.coreEmblemStage, { x: -646.65, y: 612.9, scale: 0.4894 }, t2 + 0.05);
    tl.set(identityChildren, { autoAlpha: 1, y: 0 }, t2 + 0.05);
    tl.to(s2AllOff, { autoAlpha: 1, duration: 0.32 }, t2 + 0.05);
    tl.set(dom.emblemRulerS2, { autoAlpha: 0.44 }, t2 + 0.05);
    tl.set(dom.coreEmblemStage, { autoAlpha: 0.68 }, t2 + 0.05);

    tl.add('t23', t3);
    tl.add('s3Hold', isFast ? 1.75 : 3.05);
    tl.to(s2AllOff, { autoAlpha: 0, duration: 0.25 }, t3);
    tl.to(peripheralChassis, { autoAlpha: 0.28, duration: 0.28 }, t3);
    tl.to(topBottomBars, { autoAlpha: 0.68, duration: 0.28 }, t3);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.66, duration: 0.25 }, t3);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 740, autoAlpha: 1, duration: 0.25 }, t3);
    tl.set(dom.diagonalSlashBand, { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, scaleX: 1, scaleY: 1 }, t3);
    tl.set(slashChildren, { autoAlpha: 1 }, t3 + 0.12);
    tl.set([dom.diagAstroOuterRing, dom.diagAstroInnerGroup, dom.diagAstroMid, dom.diagAstroCore, dom.diagNode1, dom.diagNode2, dom.diagNode3].filter(Boolean), { autoAlpha: 1, scale: 1 }, t3 + 0.12);
    tl.to(flattenTargets([dom.diagonalAstrolabeStage, dom.diagonalSlashBand]), { autoAlpha: 1, duration: 0.32 }, t3 + 0.12);

    tl.add('t34', t4);
    tl.add('s4Hold', isFast ? 3.20 : 5.92);
    tl.to(s3AllOff, { autoAlpha: 0, duration: 0.24 }, t4);
    tl.set(dom.letterboxTop, { yPercent: 0, autoAlpha: 1 }, t4 + 0.08);
    tl.set(dom.letterboxBottom, { yPercent: 0, autoAlpha: 1 }, t4 + 0.08);
    if (dom.brandLockup) tl.set(dom.brandLockup, { x: SHOT4_OFFSETS.brandLockup.x, y: SHOT4_OFFSETS.brandLockup.y, autoAlpha: 1 }, t4 + 0.08);
    if (dom.avatarHud) tl.set(dom.avatarHud, { x: SHOT4_OFFSETS.avatarHud.x, y: SHOT4_OFFSETS.avatarHud.y, autoAlpha: 1 }, t4 + 0.08);
    if (dom.rightBatteryHud) tl.set(dom.rightBatteryHud, { x: SHOT4_OFFSETS.rightBatteryHud.x, y: SHOT4_OFFSETS.rightBatteryHud.y, autoAlpha: 1 }, t4 + 0.08);
    if (dom.leftStageRail) tl.set(dom.leftStageRail, { x: SHOT4_OFFSETS.leftStageRail.x, y: SHOT4_OFFSETS.leftStageRail.y, autoAlpha: 1 }, t4 + 0.08);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 1.0, duration: 0.22 }, t4 + 0.08);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 960, autoAlpha: 1, duration: 0.22 }, t4 + 0.08);
    tl.to(topBottomBars, { autoAlpha: 0, duration: 0.2 }, t4 + 0.08);
    tl.to(flattenTargets([dom.bpColLeft, dom.bpColRight, dom.rightOperatorDossier, dom.rightSubRail, dom.footerCautionStrip]), { autoAlpha: 0.16, duration: 0.2 }, t4 + 0.08);
    if (dom.coaxialAstrolabeStage) tl.set(dom.coaxialAstrolabeStage, { scale: 1.26, transformOrigin: '960px 540px' }, t4 + 0.08);
    tl.set([dom.coaxAstroOuter, dom.coaxAstroHex, dom.coaxAstroCore, dom.coaxNode1, dom.coaxNode2, dom.coaxNode3].filter(Boolean), { autoAlpha: 1, scale: 1 }, t4 + 0.10);
    tl.set(dom.coaxialLockBanner, { scaleY: 1, clipPath: 'none' }, t4 + 0.10);
    tl.set(lockBannerInner, { autoAlpha: 1 }, t4 + 0.10);
    tl.to(flattenTargets([dom.coaxialAstrolabeStage, dom.coaxialLockBanner, dom.bottomLeftSquare]), { autoAlpha: 1, duration: 0.30 }, t4 + 0.10);

    tl.add('t45', t5);
    tl.add('s5Hold', isFast ? 4.40 : 8.25);
    tl.to(flattenTargets([dom.coaxialAstrolabeStage, dom.coaxialLockBanner, ...s4ClearChassis]), { autoAlpha: 0, duration: 0.26 }, t5);
    tl.to(flattenTargets([dom.letterboxTop, dom.letterboxBottom]), { autoAlpha: 0, duration: 0.26 }, t5);
    tl.set(shot4Anchors, { x: 0, y: 0 }, t5 + 0.27);
    tl.add(() => triggerCue(() => audio.playWelcomeVoice?.(dom.eqBars)), t5 + 0.04);
    tl.to(flattenTargets([dom.welcomeAxialStage, dom.welcomeOperatorCorner]), { autoAlpha: 1, duration: 0.35 }, t5 + 0.22);
    tl.to({}, { duration: 0.0001 }, tEnd - 0.0001).addLabel('end', tEnd);

    return {
      tl,
      setScrubbing(flag) { isScrubbing = Boolean(flag); },
      stopAmbient() { restoreTextState(); resetTransientVfx(); }
    };
  }

  // Prime SVG stroke-dashoffset draw-on paths (coaxRingOuter intentionally excluded for exact handoff!)
  primeDrawPaths(allDrawPaths);

  // ========================================================================
  // FULL MODE (9.80s) — V3.3 Three-Beat Continuous Choreography
  // ========================================================================
  if (resolvedMode === 'full') {
    // ----------------------------------------------------------------------
    // t12 (0.00 - 0.72s): Shot 01 -> Shot 02
    // ----------------------------------------------------------------------
    tl.add('t12', 0.00);
    tl.add(() => triggerCue(() => audio.playRelayClick?.()), 0.02);
    if (dom.motionConduit) {
      tl.set(dom.motionConduit, { autoAlpha: 0 }, 0.00);
      tl.set(dom.motionConduit, { autoAlpha: 1 }, 0.005);
    }

    // Smooth footer glide (S1 base -> S2/S3 coords)
    if (dom.footerPart1Right) {
      tl.set(dom.footerPart1Right, { autoAlpha: 1 }, 0.00);
      tl.fromTo(dom.footerPart1Right, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.10, ease: 'power1.out', immediateRender: false }, 0.005);
    }
    if (dom.footerLeft) tl.to(dom.footerLeft, { x: -5.79, y: 22.1, duration: 0.50, ease: 'rhineSnap' }, 0.06);
    if (dom.footerCenter) tl.to(dom.footerCenter, { x: 216.6, y: 42.1, duration: 0.50, ease: 'rhineSnap' }, 0.06);
    if (dom.footerRight) tl.to(dom.footerRight, { x: 0, y: 14.81, duration: 0.50, ease: 'rhineSnap' }, 0.06);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.33, duration: 0.56, ease: 'rhineSnap' }, 0.06);
    if (dom.subRailCursor) {
      tl.fromTo(dom.subRailCursor, { y: 0, autoAlpha: 0 }, { y: 220, autoAlpha: 1, duration: 0.56, ease: 'rhineSnap', immediateRender: false }, 0.06);
    }

    // Shot 01 auth cards & orbital elements exit cleanly 0.00 - 0.28s
    if (dom.authOrangeBar) {
      tl.fromTo(
        dom.authOrangeBar,
        { scaleX: 1, autoAlpha: 1, transformOrigin: 'right center' },
        { scaleX: 1.24, autoAlpha: 1, duration: 0.14, ease: 'rhineCut' },
        0.00
      ).to(
        dom.authOrangeBar,
        { autoAlpha: 0, scaleY: 0.4, duration: 0.14, ease: 'rhineExit' },
        0.14
      );
    }
    addDrawFlashPath(tl, dom.conduitT12BarGuide, 0.04, 0.28, 0.20, 0.95, 'rhineCut');

    if (s1AuthFold.length) {
      tl.to(s1AuthFold, { y: -14, autoAlpha: 0, duration: 0.20, stagger: 0.025, ease: 'rhineExit' }, 0.00);
    }
    if (s1BackgroundRetract.length) {
      tl.to(s1BackgroundRetract, { scale: 0.96, autoAlpha: 0, duration: 0.24, stagger: 0.015, transformOrigin: '50% 50%', ease: 'rhineExit' }, 0.00);
    }
    if (dom.emblemRulerS1) {
      tl.fromTo(
        dom.emblemRulerS1,
        { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 1, transformOrigin: '50% 50%' },
        { x: 86.55, y: 18.65, scale: 0.81, rotation: 45, autoAlpha: 0, duration: 0.28, ease: 'rhineExit' },
        0.00
      );
    }
    if (dom.corners.length) {
      tl.fromTo(dom.corners, { scale: 1.06 }, { scale: 1, duration: 0.26, ease: 'rhineSnap' }, 0.02);
    }

    tl.to(dom.isoCanvas, { autoAlpha: 0.88, duration: 0.40, ease: 'power2.out' }, 0.02);
    tl.to(dom.welcomeScrim, { autoAlpha: 1, duration: 0.40 }, 0.02);
    tl.to(dom.footerPart2Progress, { autoAlpha: 1, duration: 0.26 }, 0.10);

    // Exact native paired quarter-ellipse flight: (1144.65, 177.10) -> (498.00, 790.00)
    // zIndex: 23 during flight (0.04-0.56s) -> returns to 19 at dock so it never clips behind #identity-band (z=22)
    if (dom.coreEmblemStage) {
      tl.set(dom.coreEmblemStage, { zIndex: 23 }, 0.04);
      tl.set(dom.coreEmblemStage, { zIndex: 19 }, 0.56);
      tl.fromTo(
        dom.coreEmblemStage,
        { x: 0 },
        { x: -646.65, duration: 0.58, ease: 'sine.in', immediateRender: false },
        0.04
      );
      tl.fromTo(
        dom.coreEmblemStage,
        { y: 0 },
        { y: 612.90, duration: 0.58, ease: 'sine.out', immediateRender: false },
        0.04
      );
      tl.fromTo(
        dom.coreEmblemStage,
        { scale: 1, autoAlpha: 1, rotation: 0, transformOrigin: '50% 50%' },
        { scale: 0.4894, autoAlpha: 0.68, rotation: 0, duration: 0.58, ease: 'power3.inOut', immediateRender: false },
        0.04
      );
    }
    if (dom.ubuntuLogoSvg) {
      tl.fromTo(
        dom.ubuntuLogoSvg,
        { rotation: 0, transformOrigin: '50% 50%' },
        { rotation: 120, transformOrigin: '50% 50%', duration: 0.58, ease: 'power3.inOut' },
        0.04
      );
    }
    addCometTween(tl, dom.conduitT12ArcGlow, 0.04, 0.58, { len: 0.30, ease: 'none', peakAlpha: 0.92 });
    addCometTween(tl, dom.conduitT12ArcCore, 0.04, 0.58, { len: 0.22, ease: 'none', peakAlpha: 1.0 });

    // Shot 02 circular ruler draw-on in place at (498, 790)
    if (dom.emblemRulerS2) {
      tl.fromTo(
        dom.emblemRulerS2,
        { autoAlpha: 0, x: 0, y: 0, scale: 0.92, rotation: -22, transformOrigin: '50% 50%' },
        { autoAlpha: 0.46, x: 0, y: 0, scale: 1, rotation: 0, duration: 0.36, ease: 'rhineSnap', immediateRender: false },
        0.30
      );
    }
    if (rulerS2SolidPaths.length) {
      tl.to(rulerS2SolidPaths, { strokeDashoffset: 0, duration: 0.42, stagger: 0.03, ease: 'rhineSnap' }, 0.28);
    }
    if (dom.rulerS2OrangeSweep) {
      tl.fromTo(
        dom.rulerS2OrangeSweep,
        { rotation: -50, svgOrigin: '250 250' },
        { rotation: 0, svgOrigin: '250 250', duration: 0.42, ease: 'rhineOrbit' },
        0.28
      );
    }
    addRingRipple(tl, dom.conduitT12Ripple, '498 790', 0.52, 0.26, 0.95, 1.50, 0.80);

    // #identity-band opens 0.22 - 0.58s WITH interior children starting at 0.25s (stagger: 0.025, NO empty dark rectangle!)
    if (dom.identityBand) {
      tl.fromTo(
        dom.identityBand,
        { autoAlpha: 1, x: -16, y: 0, scaleX: 1, scaleY: 1, rotation: 0, clipPath: 'inset(0 100% 0 0)' },
        { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, clipPath: 'inset(0 0% 0 0)', duration: 0.36, ease: 'rhineSnap', immediateRender: false },
        0.22
      );
    }
    if (identityChildren.length) {
      tl.fromTo(
        identityChildren,
        { autoAlpha: 0, y: 8 },
        { autoAlpha: 1, y: 0, duration: 0.24, stagger: 0.025, ease: 'rhineSnap', immediateRender: false },
        0.25
      );
    }
    addSheenSweep(tl, dom.vfxSheenIdentity, 0.42, 0.30, -240, 1080, 0.84);

    // Avatar vertical laser scan + audio cue
    if (dom.avatarLaserCarrier) {
      tl.add(() => triggerCue(() => audio.playScanLaserSweep?.()), 0.28);
      tl.fromTo(
        dom.avatarLaserCarrier,
        { yPercent: -10, autoAlpha: 0 },
        {
          keyframes: [
            { yPercent: 18, autoAlpha: 0.85, duration: 0.10, ease: 'power1.in' },
            { yPercent: 86, autoAlpha: 0.85, duration: 0.26, ease: 'none' },
            { yPercent: 110, autoAlpha: 0, duration: 0.08, ease: 'power1.out' }
          ]
        },
        0.28
      );
    }

    if (dom.avatarLinkBridge) {
      tl.fromTo(
        dom.avatarLinkBridge,
        { autoAlpha: 0, x: -12, clipPath: 'inset(0 100% 0 0)' },
        { autoAlpha: 1, x: 0, clipPath: 'inset(0 0% 0 0)', duration: 0.36, ease: 'rhineSnap', immediateRender: false },
        0.24
      );
    }
    if (dom.lowerTelemetryRule) {
      tl.fromTo(
        dom.lowerTelemetryRule,
        { autoAlpha: 1, clipPath: 'inset(0 100% 0 0)' },
        { autoAlpha: 1, clipPath: 'inset(0 0% 0 0)', duration: 0.36, ease: 'rhineSnap', immediateRender: false },
        0.24
      );
    }

    // ----------------------------------------------------------------------
    // s2Hold (0.72 - 2.30s): 1.58s pure motionless readable dwell
    // ----------------------------------------------------------------------
    tl.add('s2Hold', 0.72);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 0.76);
    if (dom.hexStreamMount) {
      tl.fromTo(dom.hexStreamMount, { autoAlpha: 0 }, { autoAlpha: 0.80, duration: 0.18 }, 0.76)
        .to(dom.hexStreamMount, { autoAlpha: 0, duration: 0.16 }, 2.08);
    }

    // ----------------------------------------------------------------------
    // t23 (2.30 - 3.05s): Shot 02 -> Shot 03 (3-Beat Container Transform)
    // ----------------------------------------------------------------------
    tl.add('t23', 2.30);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 2.30);

    // Beat 1 (2.30 - 2.48s): Inner fade, ruler fades IN PLACE, core glides to (1120, 540)
    if (identityChildren.length) {
      tl.to(identityChildren, { autoAlpha: 0, y: -4, duration: 0.15, ease: 'power2.in' }, 2.30);
    }
    tl.to(flattenTargets([dom.avatarLinkBridge, dom.lowerTelemetryRule]), { autoAlpha: 0, duration: 0.15, ease: 'power2.in' }, 2.30);

    // #emblem-ruler-s2 fades out cleanly IN PLACE (never scale to 2.4x or drag!)
    if (dom.emblemRulerS2) {
      tl.to(
        dom.emblemRulerS2,
        { scale: 0.88, autoAlpha: 0, transformOrigin: '50% 50%', duration: 0.12, ease: 'power2.in' },
        2.30
      );
    }

    // #core-emblem-stage glides smoothly from Shot 02 dock (498, 790) -> Shot 03 center (1120, 540)
    if (dom.coreEmblemStage) {
      tl.set(dom.coreEmblemStage, { zIndex: 15 }, 2.34);
      tl.fromTo(
        dom.coreEmblemStage,
        { x: -646.65, y: 612.90, scale: 0.4894, autoAlpha: 0.68, rotation: 0, transformOrigin: '50% 50%' },
        { x: -24.65, y: 362.90, scale: 2.487, autoAlpha: 0.35, rotation: -15, duration: 0.40, ease: 'rhineOrbit', immediateRender: false },
        2.34
      ).to(
        dom.coreEmblemStage,
        { autoAlpha: 0, duration: 0.12, ease: 'power1.out' },
        2.70
      );
    }
    addDrawFlashPath(tl, dom.conduitT23CoreArc, 2.34, 0.28, 0.14, 0.88, 'rhineOrbit');

    // Progress rails & chassis dim smoothly during t23
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.66, duration: 0.42, ease: 'rhineSnap' }, 2.34);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 740, autoAlpha: 1, duration: 0.42, ease: 'rhineSnap' }, 2.34);
    tl.to(peripheralChassis, { autoAlpha: 0.24, duration: 0.24, ease: 'power2.out' }, 2.36);
    tl.to(topBottomBars, { autoAlpha: 0.62, duration: 0.24 }, 2.36);
    if (dom.corners.length) tl.to(dom.corners, { opacity: 0.34, duration: 0.24 }, 2.36);

    // Beat 2 (2.46 - 2.76s): Bare #identity-band collapses to 3px #E95420 beam, rotates -15°, hands off to opaque #diagonal-slash-band at 2.56s!
    if (dom.identityBand) {
      tl.set(dom.identityBand, { clipPath: 'none' }, 2.46);
      tl.to(
        dom.identityBand,
        {
          scaleY: 0.015,
          scaleX: 1.42,
          x: 102,
          y: -2,
          rotation: -15,
          backgroundColor: '#E95420',
          borderColor: '#E95420',
          transformOrigin: '50% 50%',
          duration: 0.10,
          ease: 'rhineCompress'
        },
        2.46
      ).set(dom.identityBand, { autoAlpha: 0 }, 2.56);
    }

    // Opaque #diagonal-slash-band unfolds vertically at exact data-shot="03" flip (2.56s) — NO polarity flash!
    tl.add(() => triggerCue(() => audio.playSlashImpact?.()), 2.56);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 2.56, 0.12, 0.32);

    if (dom.diagonalSlashBand) {
      tl.fromTo(
        dom.diagonalSlashBand,
        { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, scaleX: 1, scaleY: 0.04, autoAlpha: 1, transformOrigin: '50% 50%' },
        { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, scaleX: 1, scaleY: 1, autoAlpha: 1, duration: 0.20, ease: 'rhineSnap', immediateRender: false },
        2.56
      );
    }

    // Beat 3 (2.62 - 3.05s): Astrolabe draw-on, radial conduit spokes, nodes lock on tip arrival, slash copy & sheen
    if (dom.diagonalAstrolabeStage) {
      tl.set(dom.diagonalAstrolabeStage, { autoAlpha: 1, x: 0, y: 0, scale: 1, rotation: 0, transformOrigin: '1120px 540px' }, 2.62);
    }
    if (dom.diagAstroOuterRing) tl.set(dom.diagAstroOuterRing, { autoAlpha: 1 }, 2.62);
    if (dom.diagAstroInnerGroup) tl.set(dom.diagAstroInnerGroup, { autoAlpha: 1 }, 2.62);
    if (diagRingOuter) {
      tl.to(diagRingOuter, { strokeDashoffset: 0, duration: 0.34, ease: 'rhineSnap' }, 2.62);
    }
    if (diagRingMid) {
      tl.to(diagRingMid, { strokeDashoffset: 0, duration: 0.30, ease: 'rhineSnap' }, 2.66);
    }
    if (diagSolidPaths.length) {
      tl.to(diagSolidPaths, { strokeDashoffset: 0, duration: 0.30, stagger: 0.02, ease: 'rhineSnap' }, 2.64);
    }
    if (dom.diagAstroMid) {
      tl.fromTo(dom.diagAstroMid, { autoAlpha: 0, rotation: -12, svgOrigin: '1120 540' }, { autoAlpha: 1, rotation: 0, svgOrigin: '1120 540', duration: 0.26, ease: 'rhineSnap', immediateRender: false }, 2.68);
    }
    if (dom.diagAstroCore) {
      tl.fromTo(dom.diagAstroCore, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.12, ease: 'power2.out', immediateRender: false }, 2.70);
    }
    if (diagSpokeLines.length) {
      tl.to(diagSpokeLines, { strokeDashoffset: 0, duration: 0.28, stagger: 0.02, ease: 'rhineSnap' }, 2.68);
    }

    // Radial conduit spokes trace from (1120, 540) to exact node centers; nodes lock right as tip arrives!
    addDrawFlashPath(tl, dom.conduitT23Spoke1, 2.68, 0.14, 0.14, 0.94, 'rhineCut');
    addDrawFlashPath(tl, dom.conduitT23Spoke2, 2.72, 0.17, 0.14, 0.92, 'rhineCut');
    addDrawFlashPath(tl, dom.conduitT23Spoke3, 2.76, 0.20, 0.14, 0.88, 'rhineCut');

    if (dom.diagNode1) {
      tl.fromTo(dom.diagNode1, { scale: 0, autoAlpha: 0, svgOrigin: '988 47.38' }, { scale: 1, autoAlpha: 1, svgOrigin: '988 47.38', duration: 0.18, ease: 'back.out(1.6)', immediateRender: false }, 2.82);
    }
    if (dom.diagNode2) {
      tl.fromTo(dom.diagNode2, { scale: 0, autoAlpha: 0, svgOrigin: '1461.26 161' }, { scale: 1, autoAlpha: 1, svgOrigin: '1461.26 161', duration: 0.18, ease: 'back.out(1.6)', immediateRender: false }, 2.89);
    }
    if (dom.diagNode3) {
      tl.fromTo(dom.diagNode3, { scale: 0.72, autoAlpha: 0, svgOrigin: '1486.86 894.28' }, { scale: 1, autoAlpha: 1, svgOrigin: '1486.86 894.28', duration: 0.20, ease: 'rhineSnap', immediateRender: false }, 2.96);
    }

    // Slash interior typography fades in cleanly once band is mostly open (zero squash)
    if (slashChildren.length) {
      tl.fromTo(slashChildren, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.18, ease: 'power2.out', immediateRender: false }, 2.62);
    }
    addSheenSweep(tl, dom.vfxSheenSlash, 2.72, 0.33, 320, 2240, 0.90);

    // ----------------------------------------------------------------------
    // s3Hold (3.05 - 5.20s): 2.15s hold; Node 3 charge/ignition at 3.85 - 4.35s
    // ----------------------------------------------------------------------
    tl.add('s3Hold', 3.05);
    tl.add(() => triggerCue(() => audio.playServoSweep?.()), 3.85);
    addCometTween(tl, dom.conduitS3ChargeArc1, 3.85, 0.30, { len: 0.30, ease: 'power2.in', peakAlpha: 0.96 });
    addCometTween(tl, dom.conduitS3ChargeArc2, 3.88, 0.27, { len: 0.28, ease: 'power2.in', peakAlpha: 0.92 });
    addRingRipple(tl, dom.conduitS3Node3Ring, '1486.86 894.28', 4.06, 0.29, 0.9, 2.3, 0.88);
    addSheenSweep(tl, dom.vfxSheenSlash, 4.02, 0.32, 480, 2120, 0.50);
    if (diagNode3Core) {
      tl.to(diagNode3Core, { attr: { fill: tc.accent, stroke: tc.nodeActiveStroke }, duration: 0.24, ease: 'power2.inOut' }, 4.04);
    }
    if (diagNode3Ring) {
      tl.to(diagNode3Ring, { strokeOpacity: 0.76, scale: 1.08, svgOrigin: '1486.86 894.28', duration: 0.28, ease: 'power2.out' }, 4.04);
    }
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 4.38);

    // ----------------------------------------------------------------------
    // t34 (5.20 - 5.92s): Shot 03 -> Shot 04 (Exact r=380.0px Single-Ring Handoff)
    // ----------------------------------------------------------------------
    tl.add('t34', 5.20);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 5.20);

    // Beat 1 (5.20 - 5.38s): Fade slash typography & retract inner astrolabe, leaving ONLY #diag-astro-outer-ring (r=510)
    if (slashChildren.length) {
      tl.to(slashChildren, { autoAlpha: 0, duration: 0.14, ease: 'power2.in' }, 5.20);
    }
    if (diagInnerRetract.length) {
      tl.to(diagInnerRetract, { autoAlpha: 0, duration: 0.16, ease: 'power2.in' }, 5.20);
    }
    // Top/bottom bars fade out cleanly AFTER progress bar hits 100% at 5.30s
    tl.to(topBottomBars, { autoAlpha: 0, duration: 0.20, ease: 'power2.out' }, 5.34);
    tl.to(flattenTargets([dom.bpColLeft, dom.bpColRight, dom.rightOperatorDossier, dom.rightSubRail, dom.footerCautionStrip]), { autoAlpha: 0.16, duration: 0.22 }, 5.34);

    // Beat 2 (5.34 - 5.60s): Single outer-ring exact r=380.0px handoff + slash -> unclipped lock banner
    if (dom.diagonalAstrolabeStage) {
      tl.to(
        dom.diagonalAstrolabeStage,
        { x: -160, y: 0, scale: EXACT_R380_SCALE, rotation: 15, transformOrigin: '1120px 540px', duration: 0.22, ease: 'rhineOrbit' },
        5.34
      ).to(
        dom.diagonalAstrolabeStage,
        { autoAlpha: 0, duration: 0.06, ease: 'power1.out' },
        5.54
      );
    }

    // Two-stage breach choreography: 60ms framed handoff at scale 0.96, then expo.out surge to 1.26 past letterboxes
    if (dom.coaxialAstrolabeStage) {
      tl.fromTo(
        dom.coaxialAstrolabeStage,
        { autoAlpha: 0, x: 0, y: 0, scale: 0.96, rotation: 0, transformOrigin: '960px 540px' },
        { autoAlpha: 1, x: 0, y: 0, scale: 0.96, rotation: 0, duration: 0.06, ease: 'none', immediateRender: false },
        5.54
      ).to(
        dom.coaxialAstrolabeStage,
        { scale: 1.26, transformOrigin: '960px 540px', duration: 0.36, ease: 'expo.out' },
        5.60
      );
    }

    // Bare textless #diagonal-slash-band compresses -> hands off at 5.54s to unclipped #coaxial-lock-banner (NO clipPath!)
    if (dom.diagonalSlashBand) {
      tl.to(
        dom.diagonalSlashBand,
        { xPercent: -50, yPercent: -50, rotation: 0, x: 0, y: 44, scaleX: 0.352, scaleY: 0.025, transformOrigin: '50% 50%', duration: 0.20, ease: 'rhineOrbit' },
        5.34
      ).to(
        dom.diagonalSlashBand,
        { autoAlpha: 0, duration: 0.04, ease: 'power1.out' },
        5.54
      );
    }

    if (dom.coaxialLockBanner) {
      tl.fromTo(
        dom.coaxialLockBanner,
        { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 0.04, backgroundColor: tc.bannerBg, clipPath: 'none', transformOrigin: '50% 50%' },
        { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 1, backgroundColor: tc.bannerBg, clipPath: 'none', duration: 0.22, ease: 'rhineSnap', immediateRender: false },
        5.54
      );
    }

    tl.add(() => triggerCue(() => audio.playSubPressureLock?.()), 5.56);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 5.55, 0.12, 0.30);

    if (dom.letterboxTop) {
      tl.fromTo(dom.letterboxTop, { yPercent: -100, autoAlpha: 1 }, { yPercent: 0, autoAlpha: 1, duration: 0.30, ease: 'rhineCut', immediateRender: false }, 5.54);
    }
    if (dom.letterboxBottom) {
      tl.fromTo(dom.letterboxBottom, { yPercent: 100, autoAlpha: 1 }, { yPercent: 0, autoAlpha: 1, duration: 0.30, ease: 'rhineCut', immediateRender: false }, 5.54);
    }
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 1.0, duration: 0.38, ease: 'rhineSnap' }, 5.36);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 960, autoAlpha: 1, duration: 0.38, ease: 'rhineSnap' }, 5.36);

    if (dom.brandLockup) tl.to(dom.brandLockup, { autoAlpha: 1, x: SHOT4_OFFSETS.brandLockup.x, y: SHOT4_OFFSETS.brandLockup.y, duration: 0.40, ease: 'rhineSnap' }, 5.36);
    if (dom.avatarHud) tl.to(dom.avatarHud, { autoAlpha: 1, x: SHOT4_OFFSETS.avatarHud.x, y: SHOT4_OFFSETS.avatarHud.y, duration: 0.40, ease: 'rhineSnap' }, 5.36);
    if (dom.rightBatteryHud) tl.to(dom.rightBatteryHud, { autoAlpha: 1, x: SHOT4_OFFSETS.rightBatteryHud.x, y: SHOT4_OFFSETS.rightBatteryHud.y, duration: 0.40, ease: 'rhineSnap' }, 5.36);
    if (dom.leftStageRail) tl.to(dom.leftStageRail, { autoAlpha: 1, x: SHOT4_OFFSETS.leftStageRail.x, y: SHOT4_OFFSETS.leftStageRail.y, duration: 0.40, ease: 'rhineSnap' }, 5.36);
    if (dom.bottomLeftSquare) {
      tl.fromTo(
        dom.bottomLeftSquare,
        { autoAlpha: 0, x: 0, y: 0, scale: 0, scaleX: 1, scaleY: 1, backgroundColor: tc.squareBg, transformOrigin: 'top left' },
        { autoAlpha: 1, x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, backgroundColor: tc.squareBg, duration: 0.22, ease: 'rhineSnap', immediateRender: false },
        5.56
      );
    }

    // Beat 3 (5.58 - 5.96s): Inner core bounce, hex counter-rotation + draw-on, nodes pop, lock text & edge glints
    if (dom.coaxAstroCore) {
      tl.fromTo(
        dom.coaxAstroCore,
        { scale: 0.84, autoAlpha: 0, svgOrigin: '960 540' },
        { scale: 1.03, autoAlpha: 1, svgOrigin: '960 540', duration: 0.22, ease: 'power3.out', immediateRender: false },
        5.58
      ).to(
        dom.coaxAstroCore,
        { scale: 1.0, svgOrigin: '960 540', duration: 0.14, ease: 'power2.out' },
        5.80
      );
    }
    if (dom.coaxAstroHex) {
      tl.fromTo(
        dom.coaxAstroHex,
        { autoAlpha: 0, rotation: -10, svgOrigin: '960 540' },
        { autoAlpha: 1, rotation: 0, svgOrigin: '960 540', duration: 0.34, ease: 'expo.out', immediateRender: false },
        5.62
      );
    }
    if (coaxHexPoly) {
      tl.to(coaxHexPoly, { strokeDashoffset: 0, duration: 0.26, ease: 'rhineSnap' }, 5.62);
    }
    if (coaxRingInnerDash) {
      tl.to(coaxRingInnerDash, { strokeDashoffset: 0, duration: 0.26, ease: 'rhineSnap' }, 5.62);
    }
    if (coaxSolidPaths.length) {
      tl.to(coaxSolidPaths, { strokeDashoffset: 0, duration: 0.26, stagger: 0.02, ease: 'rhineSnap' }, 5.60);
    }
    if (coaxSpokeLines.length) {
      tl.to(coaxSpokeLines, { strokeDashoffset: 0, duration: 0.22, stagger: 0.014, ease: 'rhineSnap' }, 5.64);
    }

    if (dom.coaxNode1) {
      tl.fromTo(
        dom.coaxNode1,
        { scale: 0, autoAlpha: 0, svgOrigin: '960 160' },
        { scale: 1.12, autoAlpha: 1, svgOrigin: '960 160', duration: 0.18, ease: 'power3.out', immediateRender: false },
        5.66
      ).to(
        dom.coaxNode1,
        { scale: 1.0, svgOrigin: '960 160', duration: 0.12, ease: 'power2.out' },
        5.84
      );
    }
    const coaxNodeConfigs = [
      { el: dom.coaxNode2, origin: '1289.09 730', at: 5.73 },
      { el: dom.coaxNode3, origin: '630.91 730', at: 5.80 }
    ];
    coaxNodeConfigs.forEach(({ el, origin, at }) => {
      if (!el) return;
      tl.fromTo(
        el,
        { scale: 0, autoAlpha: 0, svgOrigin: origin },
        { scale: 1, autoAlpha: 1, svgOrigin: origin, duration: 0.22, ease: 'back.out(1.6)', immediateRender: false },
        at
      );
    });

    if (lockBannerTitleEl) {
      tl.fromTo(lockBannerTitleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.14, ease: 'power2.out', immediateRender: false }, 5.58);
    }
    if (lockBannerAccents.length) {
      tl.fromTo(lockBannerAccents, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.18, ease: 'power2.out', immediateRender: false }, 5.64);
    }
    if (dom.lockChevronLeft) {
      tl.fromTo(dom.lockChevronLeft, { x: -28, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 5.66);
    }
    if (dom.lockChevronRight) {
      tl.fromTo(dom.lockChevronRight, { x: 28, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 5.66);
    }
    if (lockBannerRails.length) {
      tl.fromTo(lockBannerRails, { autoAlpha: 0, scaleX: 0.72, transformOrigin: '50% 50%' }, { autoAlpha: 1, scaleX: 1, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 5.66);
    }
    if (dom.lockBannerCnStrip) {
      tl.fromTo(dom.lockBannerCnStrip, { autoAlpha: 0, y: -6 }, { autoAlpha: 1, y: 0, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 5.66);
    }
    // Crisp 2px edge glints along top/bottom edges (never crossing AUTHORIZATION COMPLETE text!)
    addEdgeGlintSweep(tl, dom.vfxSheenLockTop, 5.72, 0.24, -220, 880, 0.94);
    addEdgeGlintSweep(tl, dom.vfxSheenLockBottom, 5.72, 0.24, 880, -220, 0.94);

    // ----------------------------------------------------------------------
    // s4Hold (5.96 - 7.52s): Macro push 1.26 -> 1.285 + counter-rotation drift inside stationary mask
    // ----------------------------------------------------------------------
    tl.add('s4Hold', 5.96);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 5.98);
    if (dom.coaxialAstrolabeStage) {
      tl.to(dom.coaxialAstrolabeStage, { scale: 1.285, transformOrigin: '960px 540px', duration: 1.56, ease: 'sine.inOut' }, 5.96);
    }
    if (dom.coaxAstroOuter) {
      tl.to(dom.coaxAstroOuter, { rotation: 2.8, svgOrigin: '960 540', duration: 1.56, ease: 'sine.inOut' }, 5.96);
    }
    if (dom.coaxAstroHex) {
      tl.to(dom.coaxAstroHex, { rotation: -2.8, svgOrigin: '960 540', duration: 1.56, ease: 'sine.inOut' }, 5.96);
    }

    // ----------------------------------------------------------------------
    // t45 (7.55 - 8.25s): Shot 04 -> Shot 05
    // ----------------------------------------------------------------------
    tl.add('t45', 7.55);
    tl.add(() => triggerCue(() => audio.silenceDrop?.(200)), 7.55);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 7.55);

    if (lockBannerInner.length) {
      tl.to(lockBannerInner, { autoAlpha: 0, duration: 0.15, ease: 'power2.in' }, 7.55);
    }
    if (dom.coaxialAstrolabeStage) {
      tl.to(dom.coaxialAstrolabeStage, { scale: 0.86, autoAlpha: 0, transformOrigin: '960px 540px', duration: 0.30, ease: 'power3.in' }, 7.58);
    }

    // 3 conduit arcs converge from S4 nodes to exact .welcome-status-node (1551.44, 420) arriving at 7.98s
    addCometTween(tl, dom.conduitT45Converge1, 7.58, 0.40, { len: 0.36, ease: 'power2.inOut', peakAlpha: 0.96 });
    addCometTween(tl, dom.conduitT45Converge2, 7.60, 0.38, { len: 0.36, ease: 'power2.inOut', peakAlpha: 0.94 });
    addCometTween(tl, dom.conduitT45Converge3, 7.62, 0.36, { len: 0.34, ease: 'power2.inOut', peakAlpha: 0.90 });

    // Banner compresses to 1px line & glides y: 540 -> 560, width: 880 -> 1200 -> .welcome-axis-line
    if (dom.coaxialLockBanner) {
      tl.to(
        dom.coaxialLockBanner,
        { scaleY: 0.015, backgroundColor: '#E95420', transformOrigin: '50% 50%', duration: 0.10, ease: 'rhineCompress' },
        7.64
      ).to(
        dom.coaxialLockBanner,
        { y: 20, scaleX: 1.3636, duration: 0.14, ease: 'rhineOrbit' },
        7.74
      ).to(
        dom.coaxialLockBanner,
        { autoAlpha: 0, duration: 0.06, ease: 'power1.out' },
        7.86
      );
    }

    // Bottom-left white square -> orange operator corner bar
    if (dom.bottomLeftSquare) {
      tl.to(
        dom.bottomLeftSquare,
        { x: 21, y: -6, scaleX: 0.14, scaleY: 2.82, backgroundColor: '#E95420', transformOrigin: 'top left', duration: 0.36, ease: 'rhineOrbit' },
        7.58
      ).to(
        dom.bottomLeftSquare,
        { autoAlpha: 0, duration: 0.08, ease: 'power1.out' },
        7.94
      );
    }
    const s4OtherChassis = s4ClearChassis.filter((el) => el !== dom.bottomLeftSquare);
    tl.to(s4OtherChassis, { autoAlpha: 0, duration: 0.24, ease: 'rhineExit' }, 7.58);
    if (shot4Anchors.length) tl.set(shot4Anchors, { x: 0, y: 0 }, 7.84);

    // 7.88s: Audio restore + axial release + 06_welcome voice + brief chromatic pulse
    tl.add(() => triggerCue(() => {
      audio.restoreFromSilence?.(140);
      audio.playAxialRelease?.();
      audio.playWelcomeVoice?.(dom.eqBars);
    }), 7.88);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 7.88, 0.12, 0.28);

    if (dom.letterboxTop) tl.to(dom.letterboxTop, { yPercent: -100, autoAlpha: 0, duration: 0.28, ease: 'rhineSnap' }, 7.84);
    if (dom.letterboxBottom) tl.to(dom.letterboxBottom, { yPercent: 100, autoAlpha: 0, duration: 0.28, ease: 'rhineSnap' }, 7.84);

    if (dom.welcomeAxialStage) tl.set(dom.welcomeAxialStage, { autoAlpha: 1 }, 7.86);
    if (dom.welcomeAxisLine) {
      tl.fromTo(dom.welcomeAxisLine, { scaleX: 1, autoAlpha: 0, transformOrigin: '50% 50%' }, { scaleX: 1, autoAlpha: 1, duration: 0.10, ease: 'power2.out', immediateRender: false }, 7.86);
    }
    if (welcomeWordmarkEl) {
      tl.fromTo(welcomeWordmarkEl, { letterSpacing: '0.20em', textIndent: '0.20em' }, { letterSpacing: '0.14em', textIndent: '0.14em', duration: 0.34, ease: 'rhineSnap', immediateRender: false }, 7.90);
    }
    if (dom.welcomeChars && dom.welcomeChars.length) {
      tl.fromTo(dom.welcomeChars, { yPercent: 108, opacity: 0 }, { yPercent: 0, opacity: 1, stagger: 0.024, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 7.90);
    }
    if (dom.welcomeStatusDot) {
      tl.fromTo(dom.welcomeStatusDot, { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.22, ease: 'back.out(1.7)', immediateRender: false }, 7.98);
    }
    if (dom.welcomeStatusHalo) {
      tl.fromTo(dom.welcomeStatusHalo, { scale: 0.5, autoAlpha: 0 }, { scale: 1, autoAlpha: 0.85, duration: 0.22, ease: 'back.out(1.7)', immediateRender: false }, 7.98)
        .to(dom.welcomeStatusHalo, { scale: 1.44, autoAlpha: 0.14, duration: 0.85, ease: 'sine.inOut' }, 8.25);
    }
    addRingRipple(tl, dom.conduitT45NodeHalo, '1551.44 420', 7.96, 0.29, 0.8, 2.5, 0.88);
    addAxisGlintSweep(tl, dom.vfxSheenWelcome, 7.92, 0.33, -240, 1200, 0.96);

    const welcomeFooterNodes = flattenTargets([dom.welcomeMetaRow, dom.welcomeOperatorCorner]);
    if (welcomeFooterNodes.length) {
      tl.fromTo(welcomeFooterNodes, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, stagger: 0.04, duration: 0.26, ease: 'rhineSnap', immediateRender: false }, 7.94);
    }

    // ----------------------------------------------------------------------
    // s5Hold (8.25 - 9.80s): 1.55s clean hold
    // ----------------------------------------------------------------------
    tl.add('s5Hold', 8.25);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 8.28);
    tl.to({}, { duration: 0.0001 }, 9.7999).addLabel('end', 9.80);
  } else {
    // ======================================================================
    // FAST MODE (5.20s) — V3.3 Three-Beat Continuous Choreography
    // ======================================================================
    // t12 (0.00 - 0.40s)
    tl.add('t12', 0.00);
    tl.add(() => triggerCue(() => audio.playRelayClick?.()), 0.01);
    if (dom.motionConduit) {
      tl.set(dom.motionConduit, { autoAlpha: 0 }, 0.00);
      tl.set(dom.motionConduit, { autoAlpha: 1 }, 0.005);
    }
    if (dom.footerPart1Right) {
      tl.set(dom.footerPart1Right, { autoAlpha: 1 }, 0.00);
      tl.fromTo(dom.footerPart1Right, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.06, immediateRender: false }, 0.005);
    }
    if (dom.footerLeft) tl.to(dom.footerLeft, { x: -5.79, y: 22.1, duration: 0.28, ease: 'rhineSnap' }, 0.02);
    if (dom.footerCenter) tl.to(dom.footerCenter, { x: 216.6, y: 42.1, duration: 0.28, ease: 'rhineSnap' }, 0.02);
    if (dom.footerRight) tl.to(dom.footerRight, { x: 0, y: 14.81, duration: 0.28, ease: 'rhineSnap' }, 0.02);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.33, duration: 0.30, ease: 'rhineSnap' }, 0.02);
    if (dom.subRailCursor) tl.fromTo(dom.subRailCursor, { y: 0, autoAlpha: 0 }, { y: 220, autoAlpha: 1, duration: 0.30, ease: 'rhineSnap', immediateRender: false }, 0.02);

    if (dom.authOrangeBar) {
      tl.fromTo(dom.authOrangeBar, { scaleX: 1, autoAlpha: 1, transformOrigin: 'right center' }, { scaleX: 1.24, autoAlpha: 0, duration: 0.14, ease: 'rhineCut' }, 0.00);
    }
    addDrawFlashPath(tl, dom.conduitT12BarGuide, 0.02, 0.16, 0.12, 0.92, 'rhineCut');
    if (s1AuthFold.length) tl.to(s1AuthFold, { y: -12, autoAlpha: 0, duration: 0.14, stagger: 0.015, ease: 'rhineExit' }, 0.00);
    if (s1BackgroundRetract.length) tl.to(s1BackgroundRetract, { scale: 0.96, autoAlpha: 0, duration: 0.16, transformOrigin: '50% 50%', ease: 'rhineExit' }, 0.00);
    if (dom.emblemRulerS1) {
      tl.fromTo(dom.emblemRulerS1, { x: 0, y: 0, scale: 1, rotation: 0, autoAlpha: 1, transformOrigin: '50% 50%' }, { x: 86.55, y: 18.65, scale: 0.81, rotation: 45, autoAlpha: 0, duration: 0.18, ease: 'rhineExit' }, 0.00);
    }
    tl.to(dom.isoCanvas, { autoAlpha: 0.88, duration: 0.24 }, 0.00);
    tl.to(dom.welcomeScrim, { autoAlpha: 1, duration: 0.24 }, 0.00);
    tl.to(dom.footerPart2Progress, { autoAlpha: 1, duration: 0.18 }, 0.04);

    if (dom.coreEmblemStage) {
      tl.set(dom.coreEmblemStage, { zIndex: 23 }, 0.02);
      tl.set(dom.coreEmblemStage, { zIndex: 19 }, 0.32);
      tl.fromTo(dom.coreEmblemStage, { x: 0 }, { x: -646.65, duration: 0.32, ease: 'sine.in', immediateRender: false }, 0.02);
      tl.fromTo(dom.coreEmblemStage, { y: 0 }, { y: 612.90, duration: 0.32, ease: 'sine.out', immediateRender: false }, 0.02);
      tl.fromTo(dom.coreEmblemStage, { scale: 1, autoAlpha: 1, rotation: 0, transformOrigin: '50% 50%' }, { scale: 0.4894, autoAlpha: 0.68, rotation: 0, duration: 0.32, ease: 'power3.inOut', immediateRender: false }, 0.02);
    }
    if (dom.ubuntuLogoSvg) {
      tl.fromTo(dom.ubuntuLogoSvg, { rotation: 0, transformOrigin: '50% 50%' }, { rotation: 120, transformOrigin: '50% 50%', duration: 0.32, ease: 'power3.inOut' }, 0.02);
    }
    addCometTween(tl, dom.conduitT12ArcGlow, 0.02, 0.32, { len: 0.32, ease: 'none', peakAlpha: 0.90 });
    addCometTween(tl, dom.conduitT12ArcCore, 0.02, 0.32, { len: 0.24, ease: 'none', peakAlpha: 1.0 });

    if (dom.emblemRulerS2) {
      tl.fromTo(dom.emblemRulerS2, { autoAlpha: 0, x: 0, y: 0, scale: 0.92, rotation: -22, transformOrigin: '50% 50%' }, { autoAlpha: 0.46, x: 0, y: 0, scale: 1, rotation: 0, duration: 0.22, ease: 'rhineSnap', immediateRender: false }, 0.14);
    }
    if (rulerS2SolidPaths.length) tl.to(rulerS2SolidPaths, { strokeDashoffset: 0, duration: 0.24, stagger: 0.015, ease: 'rhineSnap' }, 0.14);
    if (dom.rulerS2OrangeSweep) tl.fromTo(dom.rulerS2OrangeSweep, { rotation: -50, svgOrigin: '250 250' }, { rotation: 0, svgOrigin: '250 250', duration: 0.24, ease: 'rhineOrbit' }, 0.14);
    addRingRipple(tl, dom.conduitT12Ripple, '498 790', 0.24, 0.16, 0.95, 1.48, 0.78);

    if (dom.identityBand) {
      tl.fromTo(dom.identityBand, { autoAlpha: 1, x: -14, y: 0, scaleX: 1, scaleY: 1, rotation: 0, clipPath: 'inset(0 100% 0 0)' }, { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, clipPath: 'inset(0 0% 0 0)', duration: 0.20, ease: 'rhineSnap', immediateRender: false }, 0.12);
    }
    if (identityChildren.length) {
      tl.fromTo(identityChildren, { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: 0.14, stagger: 0.015, ease: 'rhineSnap', immediateRender: false }, 0.14);
    }
    addSheenSweep(tl, dom.vfxSheenIdentity, 0.20, 0.20, -240, 1080, 0.82);
    if (dom.avatarLaserCarrier) {
      tl.add(() => triggerCue(() => audio.playScanLaserSweep?.()), 0.16);
      tl.fromTo(dom.avatarLaserCarrier, { yPercent: -10, autoAlpha: 0.85 }, { yPercent: 110, autoAlpha: 0, duration: 0.24, ease: 'power1.inOut' }, 0.16);
    }
    if (dom.avatarLinkBridge) {
      tl.fromTo(dom.avatarLinkBridge, { autoAlpha: 0, x: -10, clipPath: 'inset(0 100% 0 0)' }, { autoAlpha: 1, x: 0, clipPath: 'inset(0 0% 0 0)', duration: 0.20, ease: 'rhineSnap', immediateRender: false }, 0.14);
    }
    if (dom.lowerTelemetryRule) {
      tl.fromTo(dom.lowerTelemetryRule, { autoAlpha: 1, clipPath: 'inset(0 100% 0 0)' }, { autoAlpha: 1, clipPath: 'inset(0 0% 0 0)', duration: 0.20, ease: 'rhineSnap', immediateRender: false }, 0.14);
    }

    // s2Hold (0.40 - 1.35s)
    tl.add('s2Hold', 0.40);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 0.44);
    if (dom.hexStreamMount) {
      tl.fromTo(dom.hexStreamMount, { autoAlpha: 0 }, { autoAlpha: 0.78, duration: 0.14 }, 0.42)
        .to(dom.hexStreamMount, { autoAlpha: 0, duration: 0.12 }, 1.20);
    }

    // t23 (1.35 - 1.75s, data-shot="03" at 1.52s)
    tl.add('t23', 1.35);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 1.35);
    if (identityChildren.length) tl.to(identityChildren, { autoAlpha: 0, y: -4, duration: 0.10, ease: 'power2.in' }, 1.35);
    tl.to(flattenTargets([dom.avatarLinkBridge, dom.lowerTelemetryRule]), { autoAlpha: 0, duration: 0.10, ease: 'power2.in' }, 1.35);
    if (dom.emblemRulerS2) tl.to(dom.emblemRulerS2, { scale: 0.88, autoAlpha: 0, transformOrigin: '50% 50%', duration: 0.10, ease: 'power2.in' }, 1.35);
    if (dom.coreEmblemStage) {
      tl.set(dom.coreEmblemStage, { zIndex: 15 }, 1.37);
      tl.fromTo(dom.coreEmblemStage, { x: -646.65, y: 612.90, scale: 0.4894, autoAlpha: 0.68, rotation: 0, transformOrigin: '50% 50%' }, { x: -24.65, y: 362.90, scale: 2.487, autoAlpha: 0.35, rotation: -15, duration: 0.22, ease: 'rhineOrbit', immediateRender: false }, 1.37)
        .to(dom.coreEmblemStage, { autoAlpha: 0, duration: 0.08, ease: 'power1.out' }, 1.56);
    }
    addDrawFlashPath(tl, dom.conduitT23CoreArc, 1.37, 0.18, 0.08, 0.88, 'rhineOrbit');

    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 0.66, duration: 0.24, ease: 'rhineSnap' }, 1.38);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 740, autoAlpha: 1, duration: 0.24, ease: 'rhineSnap' }, 1.38);
    tl.to(peripheralChassis, { autoAlpha: 0.24, duration: 0.16 }, 1.38);
    tl.to(topBottomBars, { autoAlpha: 0.62, duration: 0.16 }, 1.38);
    if (dom.corners.length) tl.to(dom.corners, { opacity: 0.34, duration: 0.16 }, 1.38);

    if (dom.identityBand) {
      tl.set(dom.identityBand, { clipPath: 'none' }, 1.45);
      tl.to(dom.identityBand, { scaleY: 0.015, scaleX: 1.42, x: 102, y: -2, rotation: -15, backgroundColor: '#E95420', borderColor: '#E95420', transformOrigin: '50% 50%', duration: 0.07, ease: 'rhineCompress' }, 1.45)
        .set(dom.identityBand, { autoAlpha: 0 }, 1.52);
    }

    tl.add(() => triggerCue(() => audio.playSlashImpact?.()), 1.52);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 1.52, 0.10, 0.30);
    if (dom.diagonalSlashBand) {
      tl.fromTo(dom.diagonalSlashBand, { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, scaleX: 1, scaleY: 0.04, autoAlpha: 1, transformOrigin: '50% 50%' }, { xPercent: -50, yPercent: -50, rotation: -15, x: 0, y: 0, scaleX: 1, scaleY: 1, autoAlpha: 1, duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 1.52);
    }

    if (dom.diagonalAstrolabeStage) tl.set(dom.diagonalAstrolabeStage, { autoAlpha: 1, x: 0, y: 0, scale: 1, rotation: 0, transformOrigin: '1120px 540px' }, 1.54);
    if (dom.diagAstroOuterRing) tl.set(dom.diagAstroOuterRing, { autoAlpha: 1 }, 1.54);
    if (dom.diagAstroInnerGroup) tl.set(dom.diagAstroInnerGroup, { autoAlpha: 1 }, 1.54);
    if (diagRingOuter) tl.to(diagRingOuter, { strokeDashoffset: 0, duration: 0.18, ease: 'rhineSnap' }, 1.54);
    if (diagRingMid) tl.to(diagRingMid, { strokeDashoffset: 0, duration: 0.16, ease: 'rhineSnap' }, 1.56);
    if (diagSolidPaths.length) tl.to(diagSolidPaths, { strokeDashoffset: 0, duration: 0.16, stagger: 0.01, ease: 'rhineSnap' }, 1.55);
    if (dom.diagAstroMid) tl.fromTo(dom.diagAstroMid, { autoAlpha: 0, rotation: -10, svgOrigin: '1120 540' }, { autoAlpha: 1, rotation: 0, svgOrigin: '1120 540', duration: 0.16, ease: 'rhineSnap', immediateRender: false }, 1.56);
    if (dom.diagAstroCore) tl.fromTo(dom.diagAstroCore, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.08, immediateRender: false }, 1.56);
    if (diagSpokeLines.length) tl.to(diagSpokeLines, { strokeDashoffset: 0, duration: 0.15, stagger: 0.01, ease: 'rhineSnap' }, 1.56);

    addDrawFlashPath(tl, dom.conduitT23Spoke1, 1.55, 0.08, 0.08, 0.92, 'rhineCut');
    addDrawFlashPath(tl, dom.conduitT23Spoke2, 1.57, 0.10, 0.08, 0.90, 'rhineCut');
    addDrawFlashPath(tl, dom.conduitT23Spoke3, 1.59, 0.12, 0.08, 0.86, 'rhineCut');
    if (dom.diagNode1) tl.fromTo(dom.diagNode1, { scale: 0, autoAlpha: 0, svgOrigin: '988 47.38' }, { scale: 1, autoAlpha: 1, svgOrigin: '988 47.38', duration: 0.12, ease: 'back.out(1.6)', immediateRender: false }, 1.63);
    if (dom.diagNode2) tl.fromTo(dom.diagNode2, { scale: 0, autoAlpha: 0, svgOrigin: '1461.26 161' }, { scale: 1, autoAlpha: 1, svgOrigin: '1461.26 161', duration: 0.12, ease: 'back.out(1.6)', immediateRender: false }, 1.67);
    if (dom.diagNode3) tl.fromTo(dom.diagNode3, { scale: 0.72, autoAlpha: 0, svgOrigin: '1486.86 894.28' }, { scale: 1, autoAlpha: 1, svgOrigin: '1486.86 894.28', duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 1.71);
    if (slashChildren.length) tl.fromTo(slashChildren, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.12, ease: 'power2.out', immediateRender: false }, 1.55);
    addSheenSweep(tl, dom.vfxSheenSlash, 1.58, 0.17, 320, 2240, 0.88);

    // s3Hold (1.75 - 2.85s, Node 3 pulse 2.20 - 2.48s)
    tl.add('s3Hold', 1.75);
    tl.add(() => triggerCue(() => audio.playServoSweep?.()), 2.20);
    addCometTween(tl, dom.conduitS3ChargeArc1, 2.20, 0.18, { len: 0.32, ease: 'power2.in', peakAlpha: 0.94 });
    addCometTween(tl, dom.conduitS3ChargeArc2, 2.22, 0.16, { len: 0.30, ease: 'power2.in', peakAlpha: 0.90 });
    addRingRipple(tl, dom.conduitS3Node3Ring, '1486.86 894.28', 2.32, 0.16, 0.9, 2.2, 0.86);
    if (diagNode3Core) tl.to(diagNode3Core, { attr: { fill: tc.accent, stroke: tc.nodeActiveStroke }, duration: 0.16, ease: 'power2.inOut' }, 2.30);
    if (diagNode3Ring) tl.to(diagNode3Ring, { strokeOpacity: 0.76, scale: 1.08, svgOrigin: '1486.86 894.28', duration: 0.18, ease: 'power2.out' }, 2.30);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 2.52);

    // t34 (2.85 - 3.20s, data-shot="04" at 3.02s)
    tl.add('t34', 2.85);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 2.85);
    if (slashChildren.length) tl.to(slashChildren, { autoAlpha: 0, duration: 0.09, ease: 'power2.in' }, 2.85);
    if (diagInnerRetract.length) tl.to(diagInnerRetract, { autoAlpha: 0, duration: 0.09, ease: 'power2.in' }, 2.85);
    tl.to(topBottomBars, { autoAlpha: 0, duration: 0.10, ease: 'power2.out' }, 2.92);
    tl.to(flattenTargets([dom.bpColLeft, dom.bpColRight, dom.rightOperatorDossier, dom.rightSubRail, dom.footerCautionStrip]), { autoAlpha: 0.16, duration: 0.12 }, 2.92);

    if (dom.diagonalAstrolabeStage) {
      tl.to(dom.diagonalAstrolabeStage, { x: -160, y: 0, scale: EXACT_R380_SCALE, rotation: 15, transformOrigin: '1120px 540px', duration: 0.11, ease: 'rhineOrbit' }, 2.92)
        .to(dom.diagonalAstrolabeStage, { autoAlpha: 0, duration: 0.03, ease: 'power1.out' }, 3.02);
    }
    if (dom.coaxialAstrolabeStage) {
      tl.fromTo(dom.coaxialAstrolabeStage, { autoAlpha: 0, x: 0, y: 0, scale: 0.96, rotation: 0, transformOrigin: '960px 540px' }, { autoAlpha: 1, x: 0, y: 0, scale: 0.96, rotation: 0, duration: 0.03, ease: 'none', immediateRender: false }, 3.02)
        .to(dom.coaxialAstrolabeStage, { scale: 1.26, transformOrigin: '960px 540px', duration: 0.15, ease: 'expo.out' }, 3.05);
    }
    if (dom.diagonalSlashBand) {
      tl.to(dom.diagonalSlashBand, { xPercent: -50, yPercent: -50, rotation: 0, x: 0, y: 44, scaleX: 0.352, scaleY: 0.025, transformOrigin: '50% 50%', duration: 0.10, ease: 'rhineOrbit' }, 2.92)
        .to(dom.diagonalSlashBand, { autoAlpha: 0, duration: 0.03, ease: 'power1.out' }, 3.02);
    }
    if (dom.coaxialLockBanner) {
      tl.fromTo(dom.coaxialLockBanner, { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 0.04, backgroundColor: tc.bannerBg, clipPath: 'none', transformOrigin: '50% 50%' }, { autoAlpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 1, backgroundColor: tc.bannerBg, clipPath: 'none', duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 3.02);
    }
    tl.add(() => triggerCue(() => audio.playSubPressureLock?.()), 3.02);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 3.02, 0.10, 0.28);

    if (dom.letterboxTop) tl.fromTo(dom.letterboxTop, { yPercent: -100, autoAlpha: 1 }, { yPercent: 0, autoAlpha: 1, duration: 0.16, ease: 'rhineCut', immediateRender: false }, 3.02);
    if (dom.letterboxBottom) tl.fromTo(dom.letterboxBottom, { yPercent: 100, autoAlpha: 1 }, { yPercent: 0, autoAlpha: 1, duration: 0.16, ease: 'rhineCut', immediateRender: false }, 3.02);
    if (dom.stageRailTrackDone) tl.to(dom.stageRailTrackDone, { scaleY: 1.0, duration: 0.20, ease: 'rhineSnap' }, 2.94);
    if (dom.subRailCursor) tl.to(dom.subRailCursor, { y: 960, autoAlpha: 1, duration: 0.20, ease: 'rhineSnap' }, 2.94);
    if (dom.brandLockup) tl.to(dom.brandLockup, { autoAlpha: 1, x: SHOT4_OFFSETS.brandLockup.x, y: SHOT4_OFFSETS.brandLockup.y, duration: 0.22, ease: 'rhineSnap' }, 2.94);
    if (dom.avatarHud) tl.to(dom.avatarHud, { autoAlpha: 1, x: SHOT4_OFFSETS.avatarHud.x, y: SHOT4_OFFSETS.avatarHud.y, duration: 0.22, ease: 'rhineSnap' }, 2.94);
    if (dom.rightBatteryHud) tl.to(dom.rightBatteryHud, { autoAlpha: 1, x: SHOT4_OFFSETS.rightBatteryHud.x, y: SHOT4_OFFSETS.rightBatteryHud.y, duration: 0.22, ease: 'rhineSnap' }, 2.94);
    if (dom.leftStageRail) tl.to(dom.leftStageRail, { autoAlpha: 1, x: SHOT4_OFFSETS.leftStageRail.x, y: SHOT4_OFFSETS.leftStageRail.y, duration: 0.22, ease: 'rhineSnap' }, 2.94);
    if (dom.bottomLeftSquare) {
      tl.fromTo(dom.bottomLeftSquare, { autoAlpha: 0, x: 0, y: 0, scale: 0, scaleX: 1, scaleY: 1, backgroundColor: tc.squareBg, transformOrigin: 'top left' }, { autoAlpha: 1, x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, backgroundColor: tc.squareBg, duration: 0.14, ease: 'rhineSnap', immediateRender: false }, 3.02);
    }

    if (dom.coaxAstroCore) {
      tl.fromTo(dom.coaxAstroCore, { scale: 0.84, autoAlpha: 0, svgOrigin: '960 540' }, { scale: 1.03, autoAlpha: 1, svgOrigin: '960 540', duration: 0.10, ease: 'power3.out', immediateRender: false }, 3.04)
        .to(dom.coaxAstroCore, { scale: 1.0, svgOrigin: '960 540', duration: 0.06, ease: 'power2.out' }, 3.14);
    }
    if (dom.coaxAstroHex) {
      tl.fromTo(dom.coaxAstroHex, { autoAlpha: 0, rotation: -10, svgOrigin: '960 540' }, { autoAlpha: 1, rotation: 0, svgOrigin: '960 540', duration: 0.15, ease: 'expo.out', immediateRender: false }, 3.05);
    }
    if (coaxHexPoly) tl.to(coaxHexPoly, { strokeDashoffset: 0, duration: 0.14, ease: 'rhineSnap' }, 3.05);
    if (coaxRingInnerDash) tl.to(coaxRingInnerDash, { strokeDashoffset: 0, duration: 0.14, ease: 'rhineSnap' }, 3.05);
    if (coaxSolidPaths.length) tl.to(coaxSolidPaths, { strokeDashoffset: 0, duration: 0.14, stagger: 0.01, ease: 'rhineSnap' }, 3.04);
    if (coaxSpokeLines.length) tl.to(coaxSpokeLines, { strokeDashoffset: 0, duration: 0.12, ease: 'rhineSnap' }, 3.06);
    if (dom.coaxNode1) {
      tl.fromTo(dom.coaxNode1, { scale: 0, autoAlpha: 0, svgOrigin: '960 160' }, { scale: 1.12, autoAlpha: 1, svgOrigin: '960 160', duration: 0.08, ease: 'power3.out', immediateRender: false }, 3.08)
        .to(dom.coaxNode1, { scale: 1.0, svgOrigin: '960 160', duration: 0.05, ease: 'power2.out' }, 3.16);
    }
    [
      { el: dom.coaxNode2, origin: '1289.09 730', at: 3.11 },
      { el: dom.coaxNode3, origin: '630.91 730', at: 3.14 }
    ].forEach(({ el, origin, at }) => {
      if (!el) return;
      tl.fromTo(el, { scale: 0, autoAlpha: 0, svgOrigin: origin }, { scale: 1, autoAlpha: 1, svgOrigin: origin, duration: 0.12, ease: 'back.out(1.6)', immediateRender: false }, at);
    });

    if (lockBannerTitleEl) tl.fromTo(lockBannerTitleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.10, immediateRender: false }, 3.04);
    if (lockBannerAccents.length) tl.fromTo(lockBannerAccents, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.10, immediateRender: false }, 3.06);
    if (dom.lockChevronLeft) tl.fromTo(dom.lockChevronLeft, { x: -24, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 3.08);
    if (dom.lockChevronRight) tl.fromTo(dom.lockChevronRight, { x: 24, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 3.08);
    if (lockBannerRails.length) tl.fromTo(lockBannerRails, { autoAlpha: 0, scaleX: 0.72, transformOrigin: '50% 50%' }, { autoAlpha: 1, scaleX: 1, duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 3.08);
    if (dom.lockBannerCnStrip) tl.fromTo(dom.lockBannerCnStrip, { autoAlpha: 0, y: -5 }, { autoAlpha: 1, y: 0, duration: 0.12, ease: 'rhineSnap', immediateRender: false }, 3.08);
    addEdgeGlintSweep(tl, dom.vfxSheenLockTop, 3.10, 0.12, -220, 880, 0.90);
    addEdgeGlintSweep(tl, dom.vfxSheenLockBottom, 3.10, 0.12, 880, -220, 0.90);

    // s4Hold (3.20 - 4.15s)
    tl.add('s4Hold', 3.20);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 3.26);
    if (dom.coaxialAstrolabeStage) tl.to(dom.coaxialAstrolabeStage, { scale: 1.285, transformOrigin: '960px 540px', duration: 0.92, ease: 'sine.inOut' }, 3.22);
    if (dom.coaxAstroOuter) tl.to(dom.coaxAstroOuter, { rotation: 2.8, svgOrigin: '960 540', duration: 0.92, ease: 'sine.inOut' }, 3.22);
    if (dom.coaxAstroHex) tl.to(dom.coaxAstroHex, { rotation: -2.8, svgOrigin: '960 540', duration: 0.92, ease: 'sine.inOut' }, 3.22);

    // t45 (4.15 - 4.40s, data-shot="05" & 06_welcome at 4.28s)
    tl.add('t45', 4.15);
    tl.add(() => triggerCue(() => audio.silenceDrop?.(160)), 4.15);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 1 }, 4.15);
    if (lockBannerInner.length) tl.to(lockBannerInner, { autoAlpha: 0, duration: 0.07, ease: 'power2.in' }, 4.15);
    if (dom.coaxialAstrolabeStage) tl.to(dom.coaxialAstrolabeStage, { scale: 0.86, autoAlpha: 0, transformOrigin: '960px 540px', duration: 0.14, ease: 'power3.in' }, 4.16);
    addCometTween(tl, dom.conduitT45Converge1, 4.16, 0.18, { len: 0.36, ease: 'power2.inOut', peakAlpha: 0.94 });
    addCometTween(tl, dom.conduitT45Converge2, 4.17, 0.17, { len: 0.36, ease: 'power2.inOut', peakAlpha: 0.92 });
    addCometTween(tl, dom.conduitT45Converge3, 4.18, 0.16, { len: 0.34, ease: 'power2.inOut', peakAlpha: 0.88 });
    if (dom.coaxialLockBanner) {
      tl.to(dom.coaxialLockBanner, { scaleY: 0.015, backgroundColor: '#E95420', transformOrigin: '50% 50%', duration: 0.06, ease: 'rhineCompress' }, 4.18)
        .to(dom.coaxialLockBanner, { y: 20, scaleX: 1.3636, duration: 0.06, ease: 'rhineOrbit' }, 4.24)
        .to(dom.coaxialLockBanner, { autoAlpha: 0, duration: 0.04 }, 4.28);
    }
    if (dom.bottomLeftSquare) {
      tl.to(dom.bottomLeftSquare, { x: 21, y: -6, scaleX: 0.14, scaleY: 2.82, backgroundColor: '#E95420', transformOrigin: 'top left', duration: 0.18, ease: 'rhineOrbit' }, 4.16)
        .to(dom.bottomLeftSquare, { autoAlpha: 0, duration: 0.05 }, 4.34);
    }
    const s4OtherChassisFast = s4ClearChassis.filter((el) => el !== dom.bottomLeftSquare);
    tl.to(s4OtherChassisFast, { autoAlpha: 0, duration: 0.12, ease: 'rhineExit' }, 4.16);
    if (shot4Anchors.length) tl.set(shot4Anchors, { x: 0, y: 0 }, 4.28);

    tl.add(() => triggerCue(() => {
      audio.restoreFromSilence?.(120);
      audio.playAxialRelease?.();
      audio.playWelcomeVoice?.(dom.eqBars);
    }), 4.28);
    addChromaticPulse(tl, dom.vfxChromaticPulse, 4.28, 0.10, 0.26);

    if (dom.letterboxTop) tl.to(dom.letterboxTop, { yPercent: -100, autoAlpha: 0, duration: 0.16, ease: 'rhineSnap' }, 4.28);
    if (dom.letterboxBottom) tl.to(dom.letterboxBottom, { yPercent: 100, autoAlpha: 0, duration: 0.16, ease: 'rhineSnap' }, 4.28);
    if (dom.welcomeAxialStage) tl.set(dom.welcomeAxialStage, { autoAlpha: 1 }, 4.28);
    if (dom.welcomeAxisLine) tl.fromTo(dom.welcomeAxisLine, { scaleX: 1, autoAlpha: 0, transformOrigin: '50% 50%' }, { scaleX: 1, autoAlpha: 1, duration: 0.08, ease: 'power2.out', immediateRender: false }, 4.28);
    if (welcomeWordmarkEl) tl.fromTo(welcomeWordmarkEl, { letterSpacing: '0.20em', textIndent: '0.20em' }, { letterSpacing: '0.14em', textIndent: '0.14em', duration: 0.18, ease: 'rhineSnap', immediateRender: false }, 4.29);
    if (dom.welcomeChars && dom.welcomeChars.length) tl.fromTo(dom.welcomeChars, { yPercent: 108, opacity: 0 }, { yPercent: 0, opacity: 1, stagger: 0.012, duration: 0.14, ease: 'rhineSnap', immediateRender: false }, 4.29);
    if (dom.welcomeStatusDot) tl.fromTo(dom.welcomeStatusDot, { scale: 0, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: 0.12, ease: 'back.out(1.7)', immediateRender: false }, 4.33);
    if (dom.welcomeStatusHalo) {
      tl.fromTo(dom.welcomeStatusHalo, { scale: 0.5, autoAlpha: 0 }, { scale: 1, autoAlpha: 0.85, duration: 0.12, ease: 'back.out(1.7)', immediateRender: false }, 4.33)
        .to(dom.welcomeStatusHalo, { scale: 1.40, autoAlpha: 0.14, duration: 0.42, ease: 'sine.inOut' }, 4.46);
    }
    addRingRipple(tl, dom.conduitT45NodeHalo, '1551.44 420', 4.32, 0.16, 0.8, 2.4, 0.86);
    addAxisGlintSweep(tl, dom.vfxSheenWelcome, 4.30, 0.12, -240, 1200, 0.92);
    const welcomeFooterNodes = flattenTargets([dom.welcomeMetaRow, dom.welcomeOperatorCorner]);
    if (welcomeFooterNodes.length) {
      tl.fromTo(welcomeFooterNodes, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, stagger: 0.02, duration: 0.14, ease: 'rhineSnap', immediateRender: false }, 4.30);
    }

    // s5Hold (4.40 - 5.20s)
    tl.add('s5Hold', 4.40);
    if (dom.motionConduit) tl.set(dom.motionConduit, { autoAlpha: 0 }, 4.48);
    tl.to({}, { duration: 0.0001 }, 5.1999).addLabel('end', 5.20);
  }

  return {
    tl,
    setScrubbing(flag) {
      isScrubbing = Boolean(flag);
    },
    stopAmbient() {
      const resetColors = getTimelineColors();
      restoreTextState();
      resetTransientVfx();
      resetDrawPaths(allDrawPaths);
      if (diagNode3Core) {
        diagNode3Core.setAttribute('fill', resetColors.nodeStandbyFill);
        diagNode3Core.setAttribute('stroke', resetColors.nodeStandbyStroke);
      }
      if (diagNode3Ring) {
        gsap.set(diagNode3Ring, { clearProps: 'transform,strokeOpacity' });
      }
      if (dom.identityBand) {
        gsap.set(dom.identityBand, { clearProps: 'backgroundColor,borderColor,clipPath,transform' });
      }
      if (dom.coaxialLockBanner) {
        gsap.set(dom.coaxialLockBanner, { clearProps: 'backgroundColor,clipPath,transform' });
      }
      if (dom.diagonalSlashBand) {
        gsap.set(dom.diagonalSlashBand, { clearProps: 'transform' });
      }
      if (dom.bottomLeftSquare) {
        gsap.set(dom.bottomLeftSquare, { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, backgroundColor: resetColors.squareBg });
      }
      if (shot4Anchors.length) gsap.set(shot4Anchors, { x: 0, y: 0 });
      if (dom.footerLeft) gsap.set(dom.footerLeft, { x: 0, y: 0 });
      if (dom.footerCenter) gsap.set(dom.footerCenter, { x: 0, y: 0 });
      if (dom.footerRight) gsap.set(dom.footerRight, { x: 0, y: 0 });
      if (dom.footerPart1Right) gsap.set(dom.footerPart1Right, { autoAlpha: 1 });
      if (dom.stageRailTrackDone) gsap.set(dom.stageRailTrackDone, { scaleY: 0.06 });
      if (dom.subRailCursor) gsap.set(dom.subRailCursor, { y: 0, autoAlpha: 0 });
      if (dom.emblemRulerS1) gsap.set(dom.emblemRulerS1, { x: 0, y: 0, scale: 1, rotation: 0 });
      if (dom.emblemRulerS2) gsap.set(dom.emblemRulerS2, { x: 0, y: 0, scale: 1, rotation: 0 });
      if (dom.coreEmblemStage) gsap.set(dom.coreEmblemStage, { x: 0, y: 0, scale: 1, rotation: 0, zIndex: 19 });
      if (dom.ubuntuLogoSvg) gsap.set(dom.ubuntuLogoSvg, { rotation: 0 });
      if (dom.diagonalAstrolabeStage) gsap.set(dom.diagonalAstrolabeStage, { x: 0, y: 0, scale: 1, rotation: 0 });
      if (dom.coaxialAstrolabeStage) gsap.set(dom.coaxialAstrolabeStage, { x: 0, y: 0, scale: 1, rotation: 0 });
    }
  };
}
