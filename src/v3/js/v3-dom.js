let clockIntervalId = null;

const MAX_PWD_DOTS = 28;
const DEBUG_DOM = (() => {
  try {
    return new URLSearchParams(window.location.search).get('debug') === '1';
  } catch {
    return false;
  }
})();

function warnMissing(key, selector) {
  if (DEBUG_DOM) {
    console.warn(`[v3-dom] Missing element for "${key}" (${selector})`);
  }
}

export function collectV3Dom() {
  const select = (sel, key = null, required = false) => {
    const el = document.querySelector(sel);
    if (!el && required && key) warnMissing(key, sel);
    return el || null;
  };
  const selectAll = (sel) => Array.from(document.querySelectorAll(sel));

  const domEls = {
    body: document.body,
    // Stage & Shared Chassis
    stage: select('#stage', 'stage', true),
    corners: selectAll('.corner-tl, .corner-tr, .corner-bl, .corner-br'),
    cornerTopLeft: select('.corner-tl'),
    cornerTopRight: select('.corner-tr'),
    cornerBottomLeft: select('.corner-bl'),
    cornerBottomRight: select('.corner-br'),
    bgWatermark: select('[data-layer="bg-watermark"]'),
    blueprintLayer: select('.blueprint-layer', 'blueprintLayer', true),
    bpColLeft: select('[data-layer="bp-col-left"]'),
    bpColRight: select('[data-layer="bp-col-right"]'),
    hexStreamMount: select('#hex-stream-mount'),
    brandLockup: select('[data-layer="brand-lockup"]', 'brandLockup', true),
    uptimeText: select('#uptime-text'),
    topTelemetryBar: select('[data-layer="top-telemetry-bar"]', 'topTelemetryBar', true),
    topTelemetryText: select('[data-layer="top-telemetry-bar"] .top-telem-left span:nth-child(2)'),
    topTelemDot: select('.top-telem-dot'),
    clockText: select('#clock-text', 'clockText', true),
    leftStageRail: select('[data-layer="left-stage-rail"]', 'leftStageRail', true),
    stageRailTrackDone: select('#stage-rail-track-done'),
    stageRailNodes: selectAll('[data-layer="left-stage-rail"] .stage-rail-node'),
    rightSubRail: select('[data-layer="right-sub-rail"]'),
    subRailCursor: select('#sub-rail-cursor'),
    subRailDatum38: select('#sub-rail-datum-38'),
    rightOperatorDossier: select('[data-layer="right-operator-dossier"]', 'rightOperatorDossier', true),
    dossierBarcodeScan: select('#dossier-barcode-scan'),
    rightBatteryHud: select('[data-layer="right-battery-hud"]', 'rightBatteryHud', true),
    batteryLiveDot: select('.battery-live-dot'),
    batterySegments: selectAll('.battery-seg'),
    batteryActiveSeg: select('.battery-seg.is-active'),
    avatarHud: select('#avatar-hud', 'avatarHud', true),
    avatarSquareFrame: select('#avatar-square-frame'),
    avatarImg: select('#avatar-hud-img'),
    avatarSweepDash: select('#avatar-sweep-dash'),
    avatarSweepDot: select('#avatar-sweep-dot'),
    avatarReticleBrackets: selectAll('#avatar-hud .reticle-bracket'),
    avatarLaserCarrier: select('#avatar-laser-carrier'),
    avatarGlitchR: select('#avatar-glitch-r'),
    avatarGlitchC: select('#avatar-glitch-c'),
    avatarOpId: select('#avatar-op-id'),
    avatarOpLabel: select('#avatar-op-label'),
    footerLeft: select('[data-layer="footer-left"]'),
    footerCenter: select('#footer-center'),
    footerCenterPrompt: select('#footer-center-prompt', 'footerCenterPrompt', true),
    footerCenterFill: select('#footer-center-fill'),
    footerRight: select('[data-layer="footer-right"]'),
    footerPart1Right: select('#footer-part1-right'),
    footerPart2Progress: select('#footer-part2-progress'),
    footerCautionStrip: select('[data-layer="footer-caution-strip"]'),
    footerCautionSvg: select('.footer-caution-strip svg'),
    footerCautionCaption: select('.footer-caution-caption'),
    stepCounterLabel: select('#step-counter-label'),
    stepSegments: selectAll('.step-seg'),
    eqBars: select('#eq-bars'),
    muteBtn: select('#mute-btn'),
    powerBtn: select('#power-btn'),
    stage2Controls: select('.stage2-controls'),
    macroOrbitalArcs: select('.macro-orbital-arcs'),
    orbitalTrailGlow: select('#orbital-trail-glow'),
    orbitalTrailCore: select('#orbital-trail-core'),
    orbitalAnchorNodes: selectAll('.orbital-anchor-node'),
    orbitalCrosshairs: selectAll('.orbital-crosshair'),
    orbitalTangentLock: select('#orbital-tangent-lock'),
    lowerDraftingGrid: select('.lower-drafting-grid'),
    lowerDatumCoreSq: select('#lower-datum-core-sq'),
    gateReticle: select('.gate-reticle'),
    gateReticleRing: select('#gate-reticle-ring'),
    gateReticleDot: select('#gate-reticle-dot'),
    coreEmblemStage: select('#core-emblem-stage'),
    ubuntuLogoSvg: select('#ubuntu-logo-svg'),
    emblemRulerS1: select('#emblem-ruler-s1'),
    rulerS1Needle: select('#ruler-s1-needle'),
    rulerS1InnerDash: select('#ruler-s1-inner-dash'),
    rulerS1OrangeArc: select('#ruler-s1-orange-arc'),
    rulerS1CenterDot: select('#ruler-s1-center-dot'),

    // Shot 01 Auth Gate & Controls
    authHeader: select('#auth-header-block'),
    authOrangeBar: select('#auth-orange-bar'),
    authOperator: select('#auth-operator'),
    operatorFpScanline: select('#operator-fp-scanline'),
    operatorPillName: select('#operator-pill-name'),
    authForm: select('#auth-form', 'authForm', true),
    authSessionMeta: select('#auth-session-meta'),
    inputShakeWrap: select('#input-shake-wrap'),
    passwordBox: select('.password-box'),
    passwordInput: select('#password-input', 'passwordInput', true),
    pwdDots: select('#pwd-dots', 'pwdDots', true),
    pwdCaret: select('#pwd-caret', 'pwdCaret', true),
    grantBtn: select('#grant-btn', 'grantBtn', true),
    capsWarning: select('#caps-warning'),
    errorFramePulse: select('#error-frame-pulse'),

    // Power Modal
    powerModal: select('#power-modal'),
    powerCloseBtn: select('#power-close-btn'),
    powerActionBtns: selectAll('.power-choice-btn'),
    powerRebootBtn: select('#power-reboot-btn'),
    powerShutdownBtn: select('#power-shutdown-btn'),
    powerConfirmWrap: select('#power-confirm-row'),
    powerConfirmText: select('#power-confirm-msg'),
    powerConfirmYes: select('#power-exec-btn'),
    powerConfirmNo: select('#power-cancel-confirm-btn'),
    powerCancelConfirmBtn: select('#power-cancel-confirm-btn'),
    powerExecBtn: select('#power-exec-btn'),

    // Hydrated Operator / Dossier / Host Targets
    dossierCellRealm: select('[data-layer="right-operator-dossier"] .dossier-cell:nth-child(4)'),
    welcomeOperatorName: select('#welcome-operator-name'),
    welcomeSystemSub: select('#welcome-system-sub'),
    operatorNameDisplay: select('.operator-name-display'),

    // Shots 02–05 & Bridges
    isoCanvas: select('#iso-canvas', 'isoCanvas', true),
    isoVignette: select('.iso-vignette'),
    welcomeScrim: select('.welcome-scrim'),
    emblemRulerS2: select('#emblem-ruler-s2'),
    rulerS2OrangeSweep: select('#ruler-s2-orange-sweep'),
    identityBand: select('#identity-band'),
    avatarLinkBridge: select('#avatar-link-bridge'),
    lowerTelemetryRule: select('#lower-telemetry-rule'),
    loadingPctNum: select('#loading-pct-num'),
    loadingRailFill: select('#loading-rail-fill'),
    loadingCursorCarrier: select('#loading-rail-carrier'),
    polarityFlash: select('#v3-polarity-flash'),
    slantedWipe: select('#v3-slanted-wipe'),

    // Shot 03
    diagonalAstrolabeStage: select('#diagonal-astrolabe-stage'),
    diagAstroOuterRing: select('#diag-astro-outer-ring'),
    diagAstroInnerGroup: select('#diag-astro-inner-group'),
    diagRingOuter: select('#diag-ring-outer'),
    diagRingMid: select('#diag-ring-mid'),
    diagAstroOuter: select('#diag-astro-outer'),
    diagAstroMid: select('#diag-astro-mid'),
    diagAstroCore: select('#diag-astro-core'),
    diagSpokes: select('#diag-spokes'),
    diagNode1: select('#diag-node-1'),
    diagNode2: select('#diag-node-2'),
    diagNode3: select('#diag-node-3'),
    diagonalSlashBand: select('#diagonal-slash-band'),
    slashEcho1: select('.slash-echo-1'),
    slashEcho2: select('.slash-echo-2'),

    // Shot 04
    coaxialAstrolabeStage: select('#coaxial-astrolabe-stage'),
    coaxOuterMasked: select('#coax-outer-masked'),
    coaxAstroOuter: select('#coax-astro-outer'),
    coaxRingOuter: select('#coax-ring-outer'),
    coaxAstroHex: select('#coax-astro-hex'),
    coaxHexPoly: select('#coax-hex-poly'),
    coaxRingInnerDash: select('#coax-ring-inner-dash'),
    coaxAstroInner: select('#coax-astro-inner'),
    coaxAstroCore: select('#coax-astro-core'),
    coaxRingCore: select('#coax-ring-core'),
    coaxNode1: select('#coax-node-1'),
    coaxNode2: select('#coax-node-2'),
    coaxNode3: select('#coax-node-3'),
    coaxialLockBanner: select('#coaxial-lock-banner'),
    coaxialChevrons: selectAll('.lock-chevron'),
    lockChevronLeft: select('.lock-chevron-left'),
    lockChevronRight: select('.lock-chevron-right'),
    coaxialCnStrip: select('.lock-banner-cn-strip'),
    lockBannerCnStrip: select('.lock-banner-cn-strip'),
    letterboxTop: select('#letterbox-top'),
    letterboxBottom: select('#letterbox-bottom'),
    bottomLeftSquare: select('#bottom-left-square'),

    // Shot 05
    welcomeAxialStage: select('#welcome-axial-stage'),
    welcomeAxisLine: select('.welcome-axis-line'),
    welcomeChars: selectAll('.welcome-char'),
    welcomeStatusDot: select('.welcome-status-dot'),
    welcomeStatusHalo: select('.welcome-status-halo'),
    welcomeMetaRow: select('.welcome-meta-row'),
    welcomeOperatorCorner: select('#welcome-operator-corner'),

    // Continuous Vector Conduit SVG & Specular/Flash VFX
    motionConduit: select('#v3-motion-conduit'),
    conduitT12ArcGlow: select('#conduit-t12-arc-glow'),
    conduitT12ArcCore: select('#conduit-t12-arc-core'),
    conduitT12Ripple: select('#conduit-t12-ripple'),
    conduitT12BarGuide: select('#conduit-t12-bar-guide'),
    conduitT23CoreArc: select('#conduit-t23-core-arc'),
    conduitT23Spoke1: select('#conduit-t23-spoke-1'),
    conduitT23Spoke2: select('#conduit-t23-spoke-2'),
    conduitT23Spoke3: select('#conduit-t23-spoke-3'),
    conduitT23Surge1: select('#conduit-t23-surge-1'),
    conduitT23Surge2: select('#conduit-t23-surge-2'),
    conduitT23Surge3: select('#conduit-t23-surge-3'),
    conduitS3ChargeArc1: select('#conduit-s3-charge-arc-1'),
    conduitS3ChargeArc2: select('#conduit-s3-charge-arc-2'),
    conduitS3Node3Ring: select('#conduit-s3-node3-ring'),
    conduitT34NodeArc1: select('#conduit-t34-node-arc-1'),
    conduitT34NodeArc2: select('#conduit-t34-node-arc-2'),
    conduitT34NodeArc3: select('#conduit-t34-node-arc-3'),
    conduitT34ApertureRing: select('#conduit-t34-aperture-ring'),
    conduitT34CrossH: select('#conduit-t34-cross-h'),
    conduitT34CrossV: select('#conduit-t34-cross-v'),
    conduitT45Converge1: select('#conduit-t45-converge-1'),
    conduitT45Converge2: select('#conduit-t45-converge-2'),
    conduitT45Converge3: select('#conduit-t45-converge-3'),
    conduitT45NodeHalo: select('#conduit-t45-node-halo'),
    vfxSheenIdentity: select('#vfx-sheen-identity'),
    vfxSheenSlash: select('#vfx-sheen-slash'),
    vfxSheenLock: select('#vfx-sheen-lock'),
    vfxSheenLockTop: select('#vfx-sheen-lock-top'),
    vfxSheenLockBottom: select('#vfx-sheen-lock-bottom'),
    vfxSheenWelcome: select('#vfx-sheen-welcome'),
    vfxChromaticPulse: select('#vfx-chromatic-pulse'),

    // Exit Overlays
    exitOverlay: select('#v3-exit-overlay'),
    shutterTop: select('#v3-exit-overlay .shutter-blade-top'),
    shutterBottom: select('#v3-exit-overlay .shutter-blade-bottom'),
    shutterLaser: select('#v3-exit-overlay .shutter-seam-laser'),
    mosaicCanvas: select('#v3-mosaic-canvas'),
    fadeVeil: select('#v3-exit-overlay .v3-fade-veil'),
    previewDesktopReveal: select('#preview-desktop-reveal'),
  };

  // Convenience aggregate arrays
  domEls.diagNodes = [domEls.diagNode1, domEls.diagNode2, domEls.diagNode3].filter(Boolean);
  domEls.coaxNodes = [domEls.coaxNode1, domEls.coaxNode2, domEls.coaxNode3].filter(Boolean);
  domEls.conduitT23Spokes = [domEls.conduitT23Spoke1, domEls.conduitT23Spoke2, domEls.conduitT23Spoke3].filter(Boolean);
  domEls.authGates = [
    domEls.authHeader,
    domEls.authOrangeBar,
    domEls.authOperator,
    domEls.authForm,
    domEls.authSessionMeta,
  ].filter(Boolean);
  domEls.footers = [domEls.footerLeft, domEls.footerCenter, domEls.footerCautionStrip].filter(Boolean);
  domEls.shot4WhiteAnchors = [
    domEls.brandLockup,
    domEls.avatarHud,
    domEls.rightBatteryHud,
    domEls.bottomLeftSquare,
  ].filter(Boolean);
  domEls.powerConfirmBtns = [domEls.powerConfirmNo, domEls.powerConfirmYes].filter(Boolean);
  domEls.welcomeChar = domEls.welcomeChars;

  return domEls;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatClock(date) {
  return `${date.getFullYear()}.${pad2(date.getMonth() + 1)}.${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function formatUptime(totalSec) {
  const safe = Number.isFinite(Number(totalSec)) && Number(totalSec) >= 0 ? Math.floor(Number(totalSec)) : 702;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function setBindText(bindKey, value) {
  if (value === undefined || value === null || value === '') return;
  const text = String(value);
  document.querySelectorAll(`[data-bind="${bindKey}"]`).forEach((el) => {
    el.textContent = text;
  });
}

function updateBatterySegments(dom, present, percent) {
  const segs = dom?.batterySegments || [];
  if (!segs.length) return;
  if (!present) {
    segs.forEach((seg) => {
      seg.classList.remove('is-active', 'is-empty');
      seg.classList.add('is-filled');
    });
    if (dom) dom.batteryActiveSeg = null;
    return;
  }

  const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  let activeSeg = null;
  if (pct >= 100) {
    segs.forEach((seg) => {
      seg.classList.remove('is-active', 'is-empty');
      seg.classList.add('is-filled');
    });
  } else if (pct <= 0) {
    segs.forEach((seg) => {
      seg.classList.remove('is-filled', 'is-active');
      seg.classList.add('is-empty');
    });
  } else {
    const litCount = Math.max(1, Math.min(segs.length - 1, Math.round((pct / 100) * segs.length)));
    const activeIdx = litCount - 1;
    segs.forEach((seg, idx) => {
      seg.classList.remove('is-filled', 'is-active', 'is-empty');
      if (idx < activeIdx) {
        seg.classList.add('is-filled');
      } else if (idx === activeIdx) {
        seg.classList.add('is-active');
        activeSeg = seg;
      } else {
        seg.classList.add('is-empty');
      }
    });
  }
  if (dom) dom.batteryActiveSeg = activeSeg;
}

export function startClock(dom) {
  stopClock();
  const target = dom?.clockText;
  if (!target) return;
  const update = () => {
    target.textContent = formatClock(new Date());
  };
  update();
  clockIntervalId = setInterval(update, 1000);
}

export function stopClock() {
  if (clockIntervalId !== null) {
    clearInterval(clockIntervalId);
    clockIntervalId = null;
  }
}

export function hydrateV3Dom(dom, displayData, config) {
  const data = displayData || {};
  const sys = data.system && typeof data.system === 'object' ? data.system : {};
  const bat = sys.battery && typeof sys.battery === 'object' ? sys.battery : {};
  const hw = data.hardware && typeof data.hardware === 'object' ? data.hardware : {};

  const userRaw = typeof data.userName === 'string' && data.userName.trim() ? data.userName.trim() : null;
  const userUpper = userRaw ? userRaw.toUpperCase() : null;
  const loginRaw = typeof data.loginName === 'string' && data.loginName.trim()
    ? data.loginName.trim()
    : (userRaw ? userRaw.toLowerCase() : null);

  // Brand lockup
  if (data.osCodename) setBindText('osCodename', data.osCodename);
  if (data.osName) setBindText('osName', data.osName.toUpperCase());
  if (data.osVersion) setBindText('osVersion', data.osVersion);

  // Resolution & DRM
  if (sys.resolution) setBindText('resolution', sys.resolution);
  if (sys.drmMode) setBindText('drmMode', sys.drmMode);

  // Security & firmware
  if (sys.securityTag) setBindText('securityTag', sys.securityTag);
  if (sys.uefiStatus) setBindText('uefiStatus', sys.uefiStatus);
  if (sys.tpmStatus) setBindText('tpmStatus', sys.tpmStatus);

  // Left archive metadata
  if (sys.kernel) setBindText('kernel', sys.kernel);
  if (sys.initSystem) setBindText('initSystem', sys.initSystem);
  if (sys.pkgManager) setBindText('pkgManager', sys.pkgManager);

  // Network
  if (sys.networkShort) setBindText('networkShort', sys.networkShort);
  if (sys.networkSummary) setBindText('networkSummary', sys.networkSummary);

  // Right operator dossier
  if (data.shell) setBindText('shell', data.shell);
  if (sys.filesystem) setBindText('filesystem', sys.filesystem);
  if (data.group) setBindText('group', data.group);
  if (data.realm) setBindText('realm', data.realm);

  // Right battery HUD
  const hasBattery = bat.present !== false;
  if (hasBattery) {
    const devLabel = bat.device || 'BAT0';
    const hasValidPct = bat.percent !== undefined && bat.percent !== null && String(bat.percent).trim() !== '' && Number.isFinite(Number(bat.percent));
    const pct = hasValidPct ? Math.max(0, Math.min(100, Math.round(Number(bat.percent)))) : 92;
    setBindText('batteryTitle', `Battery // ${devLabel}`);
    setBindText('batteryBadge', bat.badge || 'AC online');
    setBindText('batteryPercent', `${pct}%`);
    setBindText('batteryRemaining', bat.remaining || 'AC direct');
    setBindText('batteryPowerDetail', bat.powerDetail || '');
    setBindText('batteryProfile', bat.profile || 'balanced');
    setBindText('batteryTemp', bat.temp || '—');
    updateBatterySegments(dom, true, pct);
  } else {
    setBindText('batteryTitle', 'Power // AC');
    setBindText('batteryBadge', 'AC direct');
    setBindText('batteryPercent', '100%');
    setBindText('batteryRemaining', 'AC direct');
    setBindText('batteryPowerDetail', 'No battery · AC');
    setBindText('batteryProfile', bat.profile || 'balanced');
    setBindText('batteryTemp', bat.temp || '—');
    updateBatterySegments(dom, false, 100);
  }

  // Operator identifiers & avatar metadata
  if (data.operatorId) {
    setBindText('operatorId', data.operatorId);
    setBindText('operatorLink', `${data.operatorId} // LINK LOCKED`);
  }
  if (data.operatorRole) setBindText('operatorRole', data.operatorRole);
  if (sys.arch) setBindText('avatarArch', `Profile · ${sys.arch}`);
  if (data.uid !== undefined && data.uid !== null && String(data.uid).trim()) {
    setBindText('operatorUid', `OPERATOR // UID ${String(data.uid).trim()}`);
  }
  if (userUpper) {
    setBindText('userName', userUpper);
  }
  const resolvedHome = (typeof data.home === 'string' && data.home.trim())
    ? data.home.trim()
    : (loginRaw ? `/home/${loginRaw}` : null);
  if (resolvedHome) setBindText('home', resolvedHome);
  if (data.host) setBindText('host', data.host);
  if (data.lastLogin) setBindText('lastLogin', data.lastLogin);

  // Desktop & display server
  const displayServer = data.displayServer || '';
  const desktopEnv = data.desktopEnv || '';
  if (displayServer) {
    setBindText('displayServerLine', `Display: ${displayServer}`);
    setBindText('displayServer', displayServer);
  }
  if (desktopEnv) {
    setBindText('desktopEnvLine', `Desktop: ${desktopEnv}`);
    setBindText('desktopEnv', desktopEnv);
  }

  if (data.osName || data.osVersion || displayServer || desktopEnv) {
    const osRaw = [data.osName, data.osVersion].filter(Boolean).join(' ').trim();
    const osText = (osRaw && osRaw.toLowerCase() !== 'ubuntu' ? osRaw : 'UBUNTU 26.04 LTS').toUpperCase();
    const displayText = (displayServer || 'WAYLAND').toUpperCase();
    const desktopText = (desktopEnv || '').toUpperCase();
    const subParts = [osText, displayText];
    if (desktopText && desktopText !== displayText) subParts.push(desktopText);
    setBindText('welcomeSystemSub', subParts.join(' // '));
    setBindText('welcomeMetaRight', `${osText} // ${displayText}`);
  }

  // Welcome hardware badges
  const specsRow = document.getElementById('welcome-specs-row');
  if (specsRow && Array.isArray(hw.badges)) {
    specsRow.textContent = '';
    const validBadges = hw.badges.filter((b) => typeof b === 'string' && b.trim());
    validBadges.forEach((badge, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'we-spec-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '//';
        specsRow.appendChild(sep);
      }
      const chip = document.createElement('span');
      chip.className = 'we-spec-item';
      chip.style.setProperty('--spec-delay', `${idx * 45}ms`);
      chip.textContent = badge.trim();
      specsRow.appendChild(chip);
    });
  }

  // Footer audio stack
  if (sys.audioStack) setBindText('audioStack', sys.audioStack);

  // Uptime initial display
  if (dom.uptimeText && sys.uptimeSeconds !== undefined) {
    dom.uptimeText.textContent = formatUptime(sys.uptimeSeconds);
  }

  // Apply configured SVG filterPreset if provided
  const preset = config?.avatar?.filterPreset;
  if (typeof preset === 'string' && preset.trim()) {
    document.documentElement.dataset.avatarFilter = preset.trim();
    if (dom.body) dom.body.dataset.avatarFilter = preset.trim();
  }

  // Avatar path: empty or failed load enters pure wireframe .is-empty state
  const rawAvatar = typeof data.avatar === 'string' ? data.avatar.trim() : '';
  applyAvatarSource(dom, rawAvatar);

  if (dom.pwdDots) {
    dom.pwdDots.textContent = '';
  }

  // Only start clock when not running in static config override mode
  if (!config || config.liveClock !== false) {
    startClock(dom);
  }
}

function setAvatarEmptyState(dom, isEmpty) {
  const empty = Boolean(isEmpty);
  if (dom?.avatarHud) dom.avatarHud.classList.toggle('is-empty', empty);
  if (dom?.avatarSquareFrame) dom.avatarSquareFrame.classList.toggle('is-empty', empty);
  const imgs = [dom?.avatarImg, dom?.avatarGlitchR, dom?.avatarGlitchC].filter(Boolean);
  imgs.forEach((img) => {
    if (empty) {
      img.onload = null;
      img.onerror = null;
      img.hidden = true;
      img.style.display = 'none';
      img.removeAttribute('src');
    } else {
      img.hidden = false;
      img.style.removeProperty('display');
    }
  });
}

function applyAvatarSource(dom, rawAvatar) {
  if (!rawAvatar) {
    setAvatarEmptyState(dom, true);
    return;
  }
  if (!dom?.avatarImg) {
    setAvatarEmptyState(dom, true);
    return;
  }

  dom.avatarImg.onerror = () => {
    setAvatarEmptyState(dom, true);
  };
  dom.avatarImg.onload = () => {
    setAvatarEmptyState(dom, false);
  };

  setAvatarEmptyState(dom, false);
  dom.avatarImg.src = rawAvatar;

  [dom.avatarGlitchR, dom.avatarGlitchC].forEach((glitchImg) => {
    if (!glitchImg) return;
    glitchImg.onerror = () => {
      glitchImg.onload = null;
      glitchImg.onerror = null;
      glitchImg.hidden = true;
      glitchImg.style.display = 'none';
      glitchImg.removeAttribute('src');
    };
    glitchImg.src = rawAvatar;
  });
}

export function renderPasswordDots(dom, length, opts = {}) {
  const container = dom?.pwdDots;
  if (!container) return;

  const animateLast = Boolean(opts.animateLast);
  const targetCount = Math.max(0, Math.min(MAX_PWD_DOTS, Number(length) || 0));

  while (container.children.length > targetCount) {
    container.lastElementChild.remove();
  }

  while (container.children.length < targetCount) {
    const dot = document.createElement('span');
    dot.className = 'pwd-dot';
    const isLastAdded = container.children.length === targetCount - 1;
    if (animateLast && isLastAdded) {
      dot.classList.add('pwd-dot-enter');
    }
    container.appendChild(dot);
  }
}

const SHOT_COPY = {
  '01': {
    top: 'Greeter // login gateway',
    caution: 'Local login · authorized only',
    left: '[ 01 / 06 ] Authorization',
    center: 'Awaiting credentials...',
  },
  '02': {
    top: 'Session // identity verified',
    caution: 'Biometric gate · identity confirmed',
    left: '[ 02 / 06 ] Identity verified',
    center: 'Biometric scan complete',
  },
  '03': {
    top: 'PERMISSION CHECK // LOADING',
    caution: 'Biometric gate · identity confirmed',
    left: '[ 03 / 06 ] READING PERMISSIONS',
    center: 'LOADING USER PERMISSIONS & SERVICES',
  },
  '04': {
    top: 'AUTHORIZATION // LOCKED',
    caution: 'Biometric gate · identity confirmed',
    left: '[ 05 / 06 ] AUTHORIZATION COMPLETE',
    center: 'PERMISSIONS LOCKED',
    activeRailIndex: 4,
  },
  '05': {
    top: 'SESSION // READY',
    caution: 'Biometric gate · identity confirmed',
    left: '[ 06 / 06 ] WELCOME',
    center: 'SESSION READY',
  },
};

export function setChassisShotState(dom, shotNum) {
  if (!dom) return;

  const raw = String(shotNum ?? '01');
  if (raw === 'AUTH_ERROR') {
    if (dom.body) {
      dom.body.dataset.shot = '01';
      dom.body.dataset.stage = 'auth-error';
    }
    return;
  }

  const key = raw.length === 1 ? `0${raw}` : raw;
  const activeIndex = Math.max(0, Math.min(4, (parseInt(key, 10) || 1) - 1));

  if (dom.body) {
    dom.body.dataset.shot = key;
    dom.body.dataset.stage = key === '01' ? 'standby' : `auth-success-${Math.max(1, activeIndex)}`;
    if (!dom.body.dataset.avatarFilter) {
      dom.body.dataset.avatarFilter = key === '01' ? 'mono-blueprint' : 'duotone-cyan';
    }
  }

  const stepSegs = dom.stepSegments || [];
  stepSegs.forEach((seg, i) => {
    seg.classList.remove('is-active', 'is-done');
    if (i < activeIndex) seg.classList.add('is-done');
    else if (i === activeIndex) seg.classList.add('is-active');
  });

  const copy = SHOT_COPY[key];
  const railActiveIndex = Number.isInteger(copy?.activeRailIndex) ? copy.activeRailIndex : activeIndex;

  const railNodes = dom.stageRailNodes || [];
  railNodes.forEach((node, i) => {
    node.classList.remove('is-active', 'is-done');
    if (i < railActiveIndex) node.classList.add('is-done');
    else if (i === railActiveIndex) node.classList.add('is-active');
  });

  if (copy) {
    if (dom.topTelemetryText) dom.topTelemetryText.textContent = copy.top;
    if (dom.footerCautionCaption) dom.footerCautionCaption.textContent = copy.caution;
    if (dom.stepCounterLabel) dom.stepCounterLabel.textContent = copy.left;
    if (dom.footerCenterPrompt) dom.footerCenterPrompt.textContent = copy.center;
  }

  const isShot4 = key === '04';
  if (dom.shot4WhiteAnchors) {
    dom.shot4WhiteAnchors.forEach((el) => el && el.classList.toggle('is-shot4-white', isShot4));
  }

  const isVerified = key === '02' || key === '03' || key === '04' || key === '05';
  if (dom.dossierCellRealm) dom.dossierCellRealm.classList.toggle('is-verified', isVerified);
  if (dom.avatarHud) dom.avatarHud.classList.toggle('is-verified', isVerified);
}
