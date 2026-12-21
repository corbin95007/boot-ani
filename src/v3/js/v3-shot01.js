import { gsap } from '../../vendor/gsap/index.js';
import CustomEase from '../../vendor/gsap/CustomEase.js';

gsap.registerPlugin(CustomEase);
if (!CustomEase.get?.('rhineDamp')) {
  CustomEase.create('rhineDamp', '0.22, 1, 0.36, 1');
}
if (!CustomEase.get?.('rhineSnap')) {
  CustomEase.create('rhineSnap', '0.16, 1, 0.3, 1');
}

function compact(list) {
  return list.flat(Infinity).filter(Boolean);
}

/**
 * Shot 01 staggered blueprint boot entry (~0.75s total).
 */
export function buildBootTimeline(dom, opts = {}) {
  const { reducedMotion = false, fast = false, onComplete } = opts;

  const corners = compact([dom.corners]);
  const cols = compact([dom.bpColLeft, dom.bpColRight, dom.rightSubRail]);
  const authTextBlocks = compact([dom.authHeader, dom.authOperator, dom.authSessionMeta]);
  const footers = compact([dom.footerLeft, dom.footerCenter, dom.footerRight]);
  const batterySegs = compact([dom.batterySegments]);

  const allTargets = compact([
    corners,
    cols,
    dom.brandLockup,
    dom.topTelemetryBar,
    dom.leftStageRail,
    authTextBlocks,
    dom.authOrangeBar,
    dom.authForm,
    dom.coreEmblemStage,
    dom.emblemRulerS1,
    dom.orbitalTangentLock,
    dom.gateReticle,
    dom.rightOperatorDossier,
    dom.rightBatteryHud,
    batterySegs,
    dom.avatarHud,
    footers,
    dom.footerCautionStrip,
  ]);

  const finish = () => {
    if (allTargets.length) {
      gsap.set(allTargets, { clearProps: 'willChange' });
    }
    onComplete?.();
  };

  if (reducedMotion) {
    if (allTargets.length) {
      gsap.set(allTargets, { autoAlpha: 1, x: 0, y: 0, scale: 1 });
    }
    if (cols.length) gsap.set(cols, { scaleY: 1 });
    if (dom.authOrangeBar) gsap.set(dom.authOrangeBar, { scaleX: 1 });
    if (batterySegs.length) gsap.set(batterySegs, { scaleY: 1 });

    const tl = gsap.timeline({ onComplete: finish });
    if (dom.stage) {
      tl.fromTo(dom.stage, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.14, ease: 'none' });
    } else {
      tl.to({}, { duration: 0.14 });
    }
    return tl;
  }

  const k = fast ? 0.55 : 1;
  const tl = gsap.timeline({ onComplete: finish });

  if (allTargets.length) {
    tl.set(allTargets, { willChange: 'transform, opacity' });
  }

  // Stage corners & vertical blueprint columns
  if (corners.length) {
    tl.fromTo(
      corners,
      { scale: 0.85, autoAlpha: 0 },
      { scale: 1, autoAlpha: 1, duration: 0.28 * k, ease: 'rhineSnap', stagger: 0.025 * k },
      0
    );
  }
  if (cols.length) {
    tl.fromTo(
      cols,
      { scaleY: 0, autoAlpha: 0, transformOrigin: 'top center' },
      { scaleY: 1, autoAlpha: 1, duration: 0.30 * k, ease: 'rhineDamp', stagger: 0.03 * k },
      0.02 * k
    );
  }

  // Top chrome & left navigation rail
  if (dom.brandLockup) {
    tl.fromTo(
      dom.brandLockup,
      { x: -14, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.34 * k, ease: 'rhineDamp' },
      0.06 * k
    );
  }
  if (dom.topTelemetryBar) {
    tl.fromTo(
      dom.topTelemetryBar,
      { y: -8, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 0.30 * k, ease: 'rhineDamp' },
      0.08 * k
    );
  }
  if (dom.leftStageRail) {
    tl.fromTo(
      dom.leftStageRail,
      { x: -12, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.34 * k, ease: 'rhineDamp' },
      0.12 * k
    );
  }

  // Auth gates, orange rule bar, and form
  if (dom.authOrangeBar) {
    tl.fromTo(
      dom.authOrangeBar,
      { scaleX: 0, autoAlpha: 0, transformOrigin: 'left center' },
      { scaleX: 1, autoAlpha: 1, duration: 0.28 * k, ease: 'rhineSnap' },
      0.16 * k
    );
  }
  if (authTextBlocks.length) {
    tl.fromTo(
      authTextBlocks,
      { y: 10, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 0.34 * k, ease: 'rhineDamp', stagger: 0.04 * k },
      0.20 * k
    );
  }
  if (dom.authForm) {
    tl.fromTo(
      dom.authForm,
      { y: 10, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 0.34 * k, ease: 'rhineDamp' },
      0.26 * k
    );
  }

  // Core emblem, ruler, tangent lock, and reticle
  if (dom.coreEmblemStage) {
    tl.fromTo(
      dom.coreEmblemStage,
      { scale: 0.94, autoAlpha: 0 },
      { scale: 1, autoAlpha: 1, duration: 0.40 * k, ease: 'rhineDamp' },
      0.18 * k
    );
  }
  if (dom.emblemRulerS1) {
    tl.fromTo(
      dom.emblemRulerS1,
      { scale: 0.96, autoAlpha: 0 },
      { scale: 1, autoAlpha: 1, duration: 0.38 * k, ease: 'rhineDamp' },
      0.22 * k
    );
  }
  if (dom.orbitalTangentLock) {
    tl.fromTo(
      dom.orbitalTangentLock,
      { x: 10, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.34 * k, ease: 'rhineDamp' },
      0.28 * k
    );
  }
  if (dom.gateReticle) {
    tl.fromTo(
      dom.gateReticle,
      { scale: 0.92, autoAlpha: 0 },
      { scale: 1, autoAlpha: 1, duration: 0.36 * k, ease: 'rhineDamp' },
      0.24 * k
    );
  }

  // Right-side dossier, battery HUD, segments, and avatar HUD
  if (dom.avatarHud) {
    tl.fromTo(
      dom.avatarHud,
      { x: 16, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.38 * k, ease: 'rhineDamp' },
      0.26 * k
    );
  }
  if (dom.rightOperatorDossier) {
    tl.fromTo(
      dom.rightOperatorDossier,
      { x: 16, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.36 * k, ease: 'rhineDamp' },
      0.32 * k
    );
  }
  if (dom.rightBatteryHud) {
    tl.fromTo(
      dom.rightBatteryHud,
      { x: 16, autoAlpha: 0 },
      { x: 0, autoAlpha: 1, duration: 0.36 * k, ease: 'rhineDamp' },
      0.36 * k
    );
  }
  if (batterySegs.length) {
    tl.fromTo(
      batterySegs,
      { scaleY: 0, autoAlpha: 0, transformOrigin: 'bottom center' },
      { scaleY: 1, autoAlpha: 1, duration: 0.18 * k, ease: 'rhineSnap', stagger: 0.022 * k },
      0.40 * k
    );
  }

  // Bottom footers gently rise; top-right caution strip slides gently downward
  if (footers.length) {
    tl.fromTo(
      footers,
      { y: 8, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 0.32 * k, ease: 'rhineDamp', stagger: 0.04 * k },
      0.38 * k
    );
  }
  if (dom.footerCautionStrip) {
    tl.fromTo(
      dom.footerCautionStrip,
      { y: -8, autoAlpha: 0 },
      { y: 0, autoAlpha: 1, duration: 0.32 * k, ease: 'rhineDamp' },
      0.42 * k
    );
  }

  return tl;
}

/**
 * Shot 01 large sweeping core emblem orbital trajectory + dynamic trail glint
 * + coordinate anchor proximity highlight + distance-proportional damped docking.
 */
export function createCoreEmblemOrbit(dom, opts = {}) {
  const Cx = 2218.7;
  const Cy = 540.0;
  const R = 1133.7;
  const restingX = 1144.65;
  const restingY = 177.10;

  const theta0 = Math.atan2(restingY - Cy, restingX - Cx);
  // Large sweeping orbital arc [theta0 - 0.56, theta0 + 0.025] (0.585 rad ≈ 33.5°, ~663.2px glide)
  const ARC_BELOW = 0.56;
  const ARC_ABOVE = 0.025;
  const MIN_THETA = theta0 - ARC_BELOW;
  const MAX_THETA = theta0 + ARC_ABOVE;
  const ARC_SPAN = MAX_THETA - MIN_THETA; // 0.585 rad
  const HALF_PERIOD = 9.5;
  const PEAK_ANGULAR_SPEED = (Math.PI / 2) * (ARC_SPAN / HALF_PERIOD); // rad/s for sine.inOut

  // Outer SVG arc path: M 261.87 1080.00 A 1133.7 1133.7 0 0 1 261.87 0.00 (stage left offset = 960)
  const ARC_SVG_ENDPOINT_STAGE_X = 960 + 261.87;
  const PHI_BOTTOM = Math.atan2(1080 - Cy, ARC_SVG_ENDPOINT_STAGE_X - Cx) - Math.PI * 2; // u = 0
  const PHI_TOP = Math.atan2(0 - Cy, ARC_SVG_ENDPOINT_STAGE_X - Cx); // u = 1
  const SVG_ARC_SPAN = PHI_TOP - PHI_BOTTOM; // ~0.99325 rad (~1126.05px)
  const TRAIL_MAX_FRAC = 0.098; // ~110px luminous trailing glint
  const PROXIMITY_RADIUS = 120;

  const trailGlow = dom.orbitalTrailGlow || null;
  const trailCore = dom.orbitalTrailCore || null;
  const anchorEntries = (dom.orbitalAnchorNodes || []).map((el) => ({
    el,
    y: Number(el.getAttribute('data-anchor-y')),
  })).filter((entry) => Number.isFinite(entry.y));

  const proxy = { theta: theta0 };
  let activeTween = null;
  let reducedMotion = Boolean(opts.reducedMotion);
  let isOrbiting = false;
  let isLocking = false;
  let stoppedForAuth = false;
  let lockPromise = null;
  let lockResolve = null;
  let prevTheta = theta0;
  let lastFrameMs = 0;
  let trailVel = 0;

  const resolvePendingLock = () => {
    const fn = lockResolve;
    lockResolve = null;
    lockPromise = null;
    isLocking = false;
    if (fn) fn();
  };

  const resetTrail = () => {
    trailVel = 0;
    lastFrameMs = 0;
    if (trailGlow) {
      trailGlow.setAttribute('stroke-dasharray', '0 2');
      trailGlow.setAttribute('stroke-dashoffset', '0');
      trailGlow.setAttribute('opacity', '0');
    }
    if (trailCore) {
      trailCore.setAttribute('stroke-dasharray', '0 2');
      trailCore.setAttribute('stroke-dashoffset', '0');
      trailCore.setAttribute('opacity', '0');
    }
  };

  const resetAnchors = () => {
    anchorEntries.forEach(({ el }) => {
      gsap.set(el, { clearProps: 'transform,opacity' });
    });
  };

  const updateTrail = (theta, activeMotion) => {
    if (!trailGlow && !trailCore) return;
    if (!activeMotion) {
      resetTrail();
      return;
    }

    const now = performance.now();
    const dtSec = lastFrameMs > 0 ? Math.max(0.008, Math.min(0.1, (now - lastFrameMs) / 1000)) : 0.016;
    lastFrameMs = now;

    const dTheta = theta - prevTheta;
    const rawNorm = Math.max(-1, Math.min(1, (dTheta / dtSec) / PEAK_ANGULAR_SPEED));
    trailVel += (rawNorm - trailVel) * 0.24;

    const dockFade = isLocking ? Math.min(1, Math.abs(theta - theta0) / 0.05) : 1;
    const u = Math.max(0, Math.min(1, (theta - PHI_BOTTOM) / SVG_ARC_SPAN));
    const desiredLen = TRAIL_MAX_FRAC * Math.abs(trailVel);

    let uStart = u;
    let uEnd = u;
    if (trailVel >= 0) {
      // Moving upward (u increasing): trail extends behind toward smaller u
      uStart = Math.max(0, u - desiredLen);
      uEnd = u;
    } else {
      // Moving downward (u decreasing): trail extends behind toward larger u
      uStart = u;
      uEnd = Math.min(1, u + desiredLen);
    }

    const len = Math.max(0, uEnd - uStart);
    const fade = Math.min(1, len / 0.024) * dockFade;
    const dash = len < 0.0015 ? '0 2' : `${len.toFixed(4)} 2`;
    const offset = (-uStart).toFixed(4);

    if (trailGlow) {
      trailGlow.setAttribute('stroke-dasharray', dash);
      trailGlow.setAttribute('stroke-dashoffset', offset);
      trailGlow.setAttribute('opacity', (fade * 0.95).toFixed(3));
    }
    if (trailCore) {
      trailCore.setAttribute('stroke-dasharray', dash);
      trailCore.setAttribute('stroke-dashoffset', offset);
      trailCore.setAttribute('opacity', (fade * 0.95).toFixed(3));
    }
  };

  const updateAnchorProximity = (stageY, activeMotion) => {
    if (!anchorEntries.length) return;
    if (!activeMotion) {
      resetAnchors();
      return;
    }
    const motionBlend = Math.min(1, Math.abs(proxy.theta - theta0) / 0.03);
    anchorEntries.forEach(({ el, y }) => {
      const prox = Math.max(0, 1 - Math.abs(stageY - y) / PROXIMITY_RADIUS);
      const baseOp = 1 - motionBlend * 0.28;
      const opacity = baseOp + prox * (1 - baseOp);
      const scale = 1 + prox * 0.45 * motionBlend;
      gsap.set(el, { opacity, scale });
    });
  };

  const applyAngle = (theta) => {
    const stageX = Cx + R * Math.cos(theta);
    const stageY = Cy + R * Math.sin(theta);
    const x = stageX - restingX;
    const y = stageY - restingY;
    const deltaDeg = (theta - theta0) * (180 / Math.PI);
    const rot = deltaDeg * -8.0;

    if (dom.coreEmblemStage) {
      gsap.set(dom.coreEmblemStage, { x, y });
    }
    if (dom.orbitalTangentLock) {
      gsap.set(dom.orbitalTangentLock, { x, y });
    }
    if (dom.ubuntuLogoSvg) {
      gsap.set(dom.ubuntuLogoSvg, { rotation: rot, transformOrigin: '50% 50%' });
    }
    if (dom.rulerS1Needle) {
      // #emblem-ruler-s1 viewBox is "0 0 480 360", polar core center at (240, 180)
      gsap.set(dom.rulerS1Needle, { rotation: deltaDeg * 0.45, svgOrigin: '240 180' });
    }

    const activeMotion = isOrbiting || isLocking;
    updateTrail(theta, activeMotion);
    updateAnchorProximity(stageY, activeMotion);
    prevTheta = theta;
  };

  const updatePos = () => applyAngle(proxy.theta);

  const startLoopFromMin = () => {
    if (!isOrbiting || reducedMotion || stoppedForAuth) return;
    activeTween = gsap.fromTo(
      proxy,
      { theta: MIN_THETA },
      {
        theta: MAX_THETA,
        duration: HALF_PERIOD,
        ease: 'sine.inOut',
        yoyo: true,
        repeat: -1,
        onUpdate: updatePos,
      }
    );
  };

  const start = () => {
    if (reducedMotion || isOrbiting) return;
    stoppedForAuth = false;
    if (activeTween) {
      activeTween.kill();
      activeTween = null;
    }
    resolvePendingLock();
    isOrbiting = true;
    prevTheta = proxy.theta;
    lastFrameMs = 0;

    const distToMin = Math.abs(proxy.theta - MIN_THETA);
    if (distToMin < 0.008) {
      proxy.theta = MIN_THETA;
      updatePos();
      startLoopFromMin();
      return;
    }

    const leadDuration = Math.max(0.45, (Math.min(ARC_SPAN, distToMin) / ARC_SPAN) * HALF_PERIOD);
    activeTween = gsap.to(proxy, {
      theta: MIN_THETA,
      duration: leadDuration,
      ease: 'sine.inOut',
      onUpdate: updatePos,
      onComplete: () => {
        activeTween = null;
        startLoopFromMin();
      },
    });
  };

  const lockToRest = (options = {}) => {
    if (Math.abs(proxy.theta - theta0) < 0.002) {
      if (activeTween) {
        activeTween.kill();
        activeTween = null;
      }
      isOrbiting = false;
      proxy.theta = theta0;
      prevTheta = theta0;
      updatePos();
      resolvePendingLock();
      resetTrail();
      resetAnchors();
      return Promise.resolve();
    }

    if (isLocking && lockPromise) {
      return lockPromise;
    }

    if (activeTween) {
      activeTween.kill();
      activeTween = null;
    }
    isOrbiting = false;
    isLocking = true;

    const ratio = Math.min(1, Math.abs(proxy.theta - theta0) / ARC_SPAN);
    const dur = options.maxDuration
      ? Math.min(options.maxDuration, 0.45 + ratio * 0.25)
      : (1.10 + ratio * 0.55);

    lockPromise = new Promise((resolve) => {
      lockResolve = resolve;
    });

    activeTween = gsap.to(proxy, {
      theta: theta0,
      duration: dur,
      ease: 'rhineDamp',
      onUpdate: updatePos,
      onComplete: () => {
        activeTween = null;
        proxy.theta = theta0;
        prevTheta = theta0;
        resolvePendingLock();
        applyAngle(theta0);
        resetTrail();
        resetAnchors();
      },
    });

    return lockPromise;
  };

  const smoothDockForAuth = () => {
    stoppedForAuth = true;
    isOrbiting = false;

    if (Math.abs(proxy.theta - theta0) < 0.004) {
      if (activeTween) {
        activeTween.kill();
        activeTween = null;
      }
      proxy.theta = theta0;
      prevTheta = theta0;
      resolvePendingLock();
      applyAngle(theta0);
      resetTrail();
      resetAnchors();
      return Promise.resolve();
    }

    if (activeTween) {
      activeTween.kill();
      activeTween = null;
    }
    resolvePendingLock();
    isLocking = true;

    const ratio = Math.min(1, Math.abs(proxy.theta - theta0) / ARC_SPAN);
    const dur = 0.45 + ratio * 0.25;

    lockPromise = new Promise((resolve) => {
      lockResolve = resolve;
    });

    activeTween = gsap.to(proxy, {
      theta: theta0,
      duration: dur,
      ease: 'rhineDamp',
      onUpdate: updatePos,
      onComplete: () => {
        activeTween = null;
        proxy.theta = theta0;
        prevTheta = theta0;
        resolvePendingLock();
        applyAngle(theta0);
        resetTrail();
        resetAnchors();
      },
    });

    return lockPromise;
  };

  const resumeIfEmpty = () => {
    if (reducedMotion || stoppedForAuth || isOrbiting) return;
    if (activeTween) {
      activeTween.kill();
      activeTween = null;
    }
    resolvePendingLock();
    start();
  };

  const resetToRest = () => {
    isOrbiting = false;
    stoppedForAuth = false;
    if (activeTween) {
      activeTween.kill();
      activeTween = null;
    }
    resolvePendingLock();
    proxy.theta = theta0;
    prevTheta = theta0;
    applyAngle(theta0);
    resetTrail();
    resetAnchors();
  };

  const setReducedMotion = (flag) => {
    reducedMotion = Boolean(flag);
    if (reducedMotion) {
      resetToRest();
    }
  };

  const getState = () => ({
    theta: proxy.theta,
    theta0,
    minTheta: MIN_THETA,
    maxTheta: MAX_THETA,
    arcSpan: ARC_SPAN,
    halfPeriod: HALF_PERIOD,
    isOrbiting,
    isLocking,
    isAtRest: Math.abs(proxy.theta - theta0) < 0.004,
  });

  return {
    start,
    lockToRest,
    smoothDockForAuth,
    resumeIfEmpty,
    stop: resetToRest,
    hardReset: resetToRest,
    resetToRest,
    setReducedMotion,
    getState,
  };
}

/**
 * 12 asynchronous low-amplitude breathing points for Shot 01.
 * Prime/irrational periods prevent lockstep synchronization; zero leaks on pause/kill.
 */
export function createShot01Breathing(dom, opts = {}) {
  const { audio = null } = opts;
  let reducedMotion = Boolean(opts.reducedMotion);
  let tweens = [];
  let eqTween = null;
  let uptimeTimerId = null;
  const rawUptime = opts.uptimeSeconds ?? opts.displayData?.system?.uptimeSeconds;
  const parsedUptime = (typeof rawUptime === 'number' || (typeof rawUptime === 'string' && rawUptime.trim() !== ''))
    ? Number(rawUptime)
    : NaN;
  let uptimeSeconds = Number.isFinite(parsedUptime) && parsedUptime >= 0 ? Math.floor(parsedUptime) : 702;
  let running = false;
  let paused = false;

  const formatUptime = (totalSec) => {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  if (dom.uptimeText) {
    dom.uptimeText.textContent = formatUptime(uptimeSeconds);
  }

  const startUptimeTimer = () => {
    if (uptimeTimerId !== null || !dom.uptimeText) return;
    uptimeTimerId = setInterval(() => {
      uptimeSeconds += 1;
      if (dom.uptimeText) {
        dom.uptimeText.textContent = formatUptime(uptimeSeconds);
      }
    }, 1000);
  };

  const stopUptimeTimer = () => {
    if (uptimeTimerId !== null) {
      clearInterval(uptimeTimerId);
      uptimeTimerId = null;
    }
  };

  const getEqBars = () => {
    if (!dom.eqBars) return [];
    if (dom.eqBars instanceof Element) {
      return Array.from(dom.eqBars.querySelectorAll('.eq-bar'));
    }
    return compact([dom.eqBars]);
  };

  const getActiveRailMarker = () => {
    return document.querySelector('.stage-rail-node.is-active .rail-marker');
  };

  const getClockwiseCorners = () => {
    return compact([
      dom.cornerTopLeft,
      dom.cornerTopRight,
      dom.cornerBottomRight,
      dom.cornerBottomLeft,
    ]);
  };

  const shouldRunEq = () => {
    return !(audio?.isVoicePlaying?.() || audio?.isMuted?.());
  };

  const resume = () => {
    if (reducedMotion || !running || !paused) return;
    paused = false;
    tweens.forEach((tw) => {
      if (tw !== eqTween) tw.resume();
    });
    if (eqTween) {
      if (shouldRunEq()) eqTween.resume();
      else eqTween.pause();
    }
    startUptimeTimer();
  };

  const start = () => {
    if (reducedMotion) return;
    if (running && paused) {
      resume();
      return;
    }
    if (running) return;

    running = true;
    paused = false;
    tweens = [];
    eqTween = null;

    // 1. Upper-left: reticle dashed ring rotation (60s), center dot (1.7s), active rail marker (1.4s)
    if (dom.gateReticleRing) {
      tweens.push(
        gsap.to(dom.gateReticleRing, {
          rotation: '+=360',
          duration: 60,
          repeat: -1,
          ease: 'none',
          svgOrigin: '120 120',
        })
      );
    }
    if (dom.gateReticleDot) {
      tweens.push(
        gsap.fromTo(
          dom.gateReticleDot,
          { opacity: 1 },
          { opacity: 0.42, duration: 1.7, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
    const activeMarker = getActiveRailMarker();
    if (activeMarker) {
      tweens.push(
        gsap.fromTo(
          activeMarker,
          { opacity: 1 },
          { opacity: 0.55, duration: 1.4, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 2. Mid-right: tangent lock opacity pulse (1.2s, does not touch x/y controlled by orbit)
    if (dom.orbitalTangentLock) {
      tweens.push(
        gsap.fromTo(
          dom.orbitalTangentLock,
          { opacity: 1 },
          { opacity: 0.72, duration: 1.2, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 3. Upper-right: periodic biometric avatar laser scan (7.5s cycle) + top telemetry dot (1.5s)
    if (dom.avatarLaserCarrier) {
      const scanTl = gsap.timeline({ repeat: -1, repeatDelay: 6.4 });
      scanTl
        .fromTo(
          dom.avatarLaserCarrier,
          { autoAlpha: 0, yPercent: -10 },
          { autoAlpha: 0.34, yPercent: 50, duration: 0.55, ease: 'sine.in' }
        )
        .to(dom.avatarLaserCarrier, {
          autoAlpha: 0,
          yPercent: 110,
          duration: 0.55,
          ease: 'sine.out',
        });
      tweens.push(scanTl);
    }
    if (dom.topTelemDot) {
      tweens.push(
        gsap.fromTo(
          dom.topTelemDot,
          { opacity: 1 },
          { opacity: 0.45, duration: 1.5, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 4. Lower-right: battery live dot (1.3s) + active segment (1.9s)
    if (dom.batteryLiveDot) {
      tweens.push(
        gsap.fromTo(
          dom.batteryLiveDot,
          { scale: 0.86, opacity: 0.5, transformOrigin: '50% 50%' },
          { scale: 1.12, opacity: 1, duration: 1.3, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
    if (dom.batteryActiveSeg) {
      tweens.push(
        gsap.fromTo(
          dom.batteryActiveSeg,
          { opacity: 0.65 },
          { opacity: 1, duration: 1.9, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 5. Lower-left: subtle idle EQ shimmer (0.9s stagger 0.15, gated by muted/voice)
    const eqBarEls = getEqBars();
    if (eqBarEls.length && shouldRunEq()) {
      eqTween = gsap.to(eqBarEls, {
        scaleY: 1.6,
        duration: 0.9,
        ease: 'sine.inOut',
        yoyo: true,
        repeat: -1,
        transformOrigin: 'bottom center',
        stagger: { each: 0.15, from: 'start' },
        onRepeat: () => {
          if (!shouldRunEq() && eqTween) {
            eqTween.pause();
            gsap.set(eqBarEls, { scaleY: 1 });
          }
        },
      });
      tweens.push(eqTween);
    }

    // 6. Polar Compass (#emblem-ruler-s1): inner dashed ring (-360°/88s), orange arc (3.1s), center dot (2.3s)
    if (dom.rulerS1InnerDash) {
      tweens.push(
        gsap.to(dom.rulerS1InnerDash, {
          rotation: '-=360',
          duration: 88,
          repeat: -1,
          ease: 'none',
          svgOrigin: '240 180',
        })
      );
    }
    if (dom.rulerS1OrangeArc) {
      tweens.push(
        gsap.fromTo(
          dom.rulerS1OrangeArc,
          { opacity: 0.72 },
          { opacity: 1, duration: 3.1, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
    if (dom.rulerS1CenterDot) {
      tweens.push(
        gsap.fromTo(
          dom.rulerS1CenterDot,
          { opacity: 0.55 },
          { opacity: 1, duration: 2.3, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 7. Avatar Outer Sweep (#avatar-hud): dashed arc (+360°/72s), sweep dot (2.1s), 4 brackets (±1.5px, 4.3s)
    if (dom.avatarSweepDash) {
      tweens.push(
        gsap.to(dom.avatarSweepDash, {
          rotation: '+=360',
          duration: 72,
          repeat: -1,
          ease: 'none',
          svgOrigin: '200 200',
        })
      );
    }
    if (dom.avatarSweepDot) {
      tweens.push(
        gsap.fromTo(
          dom.avatarSweepDot,
          { opacity: 0.45 },
          { opacity: 1, duration: 2.1, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
    const brackets = dom.avatarReticleBrackets || [];
    brackets.forEach((el) => {
      const dx = el.classList.contains('rb-tl') || el.classList.contains('rb-bl') ? -1.5 : 1.5;
      const dy = el.classList.contains('rb-tl') || el.classList.contains('rb-tr') ? -1.5 : 1.5;
      tweens.push(
        gsap.fromTo(
          el,
          { x: 0, y: 0 },
          { x: dx, y: dy, duration: 4.3, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    });

    // 8. Biometric Fingerprint Scan (#operator-fp-scanline): y -4 ↔ +4, opacity 0.45 ↔ 1.0 (2.8s)
    if (dom.operatorFpScanline) {
      tweens.push(
        gsap.fromTo(
          dom.operatorFpScanline,
          { y: -4, opacity: 0.45 },
          { y: 4, opacity: 1, duration: 2.8, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 9. Macro-Orbital Crosshairs (.orbital-crosshair): staggered wave (0.38 ↔ 0.88, 5.3s, stagger 0.7)
    // (Note: .orbital-anchor-node proximity highlight is driven directly by createCoreEmblemOrbit)
    const crosshairs = dom.orbitalCrosshairs || [];
    if (crosshairs.length) {
      tweens.push(
        gsap.fromTo(
          crosshairs,
          { opacity: 0.38 },
          { opacity: 0.88, duration: 5.3, yoyo: true, repeat: -1, ease: 'sine.inOut', stagger: 0.7 }
        )
      );
    }

    // 10. Lower Drafting Datum (#lower-datum-core-sq, 2.7s) & Clockwise Stage Corner Brackets (6.1s, stagger 1.1)
    if (dom.lowerDatumCoreSq) {
      tweens.push(
        gsap.fromTo(
          dom.lowerDatumCoreSq,
          { opacity: 0.45 },
          { opacity: 1, duration: 2.7, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
    const corners = getClockwiseCorners();
    if (corners.length) {
      tweens.push(
        gsap.fromTo(
          corners,
          { opacity: 0.6 },
          { opacity: 0.95, duration: 6.1, yoyo: true, repeat: -1, ease: 'sine.inOut', stagger: 1.1 }
        )
      );
    }

    // 11. Right Dossier Barcode Read-Head (#dossier-barcode-scan, 6.8s sweep) & Caution Stripe (3.7s)
    if (dom.dossierBarcodeScan) {
      const barcodeTl = gsap.timeline({ repeat: -1, repeatDelay: 5.0 });
      barcodeTl
        .fromTo(
          dom.dossierBarcodeScan,
          { x: 0, opacity: 0 },
          { x: 40, opacity: 0.78, duration: 0.35, ease: 'sine.in' }
        )
        .to(dom.dossierBarcodeScan, {
          x: 280,
          opacity: 0.78,
          duration: 1.1,
          ease: 'none',
        })
        .to(dom.dossierBarcodeScan, {
          x: 318,
          opacity: 0,
          duration: 0.35,
          ease: 'sine.out',
        });
      tweens.push(barcodeTl);
    }
    if (dom.footerCautionSvg) {
      tweens.push(
        gsap.fromTo(
          dom.footerCautionSvg,
          { opacity: 0.7 },
          { opacity: 1, duration: 3.7, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }

    // 12. Live Uptime Counter (#uptime-text, 1000ms interval) & Right Sub-Rail 38 Datum (2.9s)
    startUptimeTimer();
    if (dom.subRailDatum38) {
      tweens.push(
        gsap.fromTo(
          dom.subRailDatum38,
          { opacity: 0.58 },
          { opacity: 1, duration: 2.9, yoyo: true, repeat: -1, ease: 'sine.inOut' }
        )
      );
    }
  };

  const pause = () => {
    if (!running || paused) return;
    paused = true;
    tweens.forEach((tw) => tw.pause());
    stopUptimeTimer();
  };

  const kill = () => {
    tweens.forEach((tw) => tw.kill());
    tweens = [];
    eqTween = null;
    stopUptimeTimer();
    running = false;
    paused = false;

    const eqBarEls = getEqBars();
    const activeMarker = getActiveRailMarker();
    const corners = getClockwiseCorners();
    const resetTargets = compact([
      dom.gateReticleDot,
      activeMarker,
      dom.topTelemDot,
      dom.batteryLiveDot,
      dom.batteryActiveSeg,
      eqBarEls,
      dom.rulerS1OrangeArc,
      dom.rulerS1CenterDot,
      dom.avatarSweepDot,
      dom.avatarReticleBrackets,
      dom.operatorFpScanline,
      dom.orbitalCrosshairs,
      dom.lowerDatumCoreSq,
      corners,
      dom.footerCautionSvg,
      dom.subRailDatum38,
    ]);
    if (resetTargets.length) {
      gsap.set(resetTargets, { clearProps: 'transform,opacity' });
    }
    if (dom.gateReticleRing) {
      gsap.set(dom.gateReticleRing, { clearProps: 'transform' });
    }
    if (dom.rulerS1InnerDash) {
      gsap.set(dom.rulerS1InnerDash, { clearProps: 'transform' });
    }
    if (dom.avatarSweepDash) {
      gsap.set(dom.avatarSweepDash, { clearProps: 'transform' });
    }
    if (dom.orbitalTangentLock) {
      gsap.set(dom.orbitalTangentLock, { clearProps: 'opacity' });
    }
    if (dom.avatarLaserCarrier) {
      gsap.set(dom.avatarLaserCarrier, { autoAlpha: 0, clearProps: 'transform' });
    }
    if (dom.dossierBarcodeScan) {
      gsap.set(dom.dossierBarcodeScan, { x: 0, opacity: 0 });
    }
  };

  const setReducedMotion = (flag) => {
    reducedMotion = Boolean(flag);
    if (reducedMotion) {
      kill();
    }
  };

  const getActiveCount = () => {
    if (!running || paused || reducedMotion) return 0;
    const activeTweens = tweens.filter((tw) => tw && typeof tw.isActive === 'function' ? !tw.paused() : false).length;
    return activeTweens + (uptimeTimerId !== null ? 1 : 0);
  };

  return {
    start,
    pause,
    resume,
    stop: kill,
    kill,
    setReducedMotion,
    getActiveCount,
  };
}

/**
 * Auth error feedback: safe prompt text update (never overwrites footerCenter container),
 * bipolar damped input shake, chromatic avatar glitch, and clean teardown.
 */
export function playAuthError(dom, opts = {}) {
  const {
    reducedMotion = false,
    message = 'ACCESS DENIED // 验证失败',
    onDone,
  } = opts;

  let finished = false;
  let restoreTimer = null;

  const promptEl = dom.footerCenterPrompt || null;
  const origPrompt = promptEl ? promptEl.textContent : '';
  const origPromptColor = promptEl ? promptEl.style.color : '';

  if (promptEl) {
    promptEl.textContent = message;
    promptEl.style.color = '#ff4d4d';
  }
  dom.passwordBox?.classList.add('is-error');
  dom.authForm?.classList.add('is-error');

  const tl = gsap.timeline();

  const clearGlitch = () => {
    dom.avatarHud?.classList.remove('is-glitching');
    const glitchLayers = compact([dom.avatarGlitchR, dom.avatarGlitchC]);
    if (glitchLayers.length) {
      gsap.set(glitchLayers, { clearProps: 'transform,opacity' });
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;

    if (restoreTimer !== null) {
      clearTimeout(restoreTimer);
      restoreTimer = null;
    }
    tl.kill();

    if (dom.inputShakeWrap) gsap.set(dom.inputShakeWrap, { x: 0 });
    if (dom.errorFramePulse) gsap.set(dom.errorFramePulse, { autoAlpha: 0 });
    clearGlitch();

    dom.passwordBox?.classList.remove('is-error');
    dom.authForm?.classList.remove('is-error');

    if (promptEl) {
      promptEl.textContent = origPrompt;
      promptEl.style.color = origPromptColor;
    }

    onDone?.();
  };

  if (reducedMotion) {
    if (dom.errorFramePulse) {
      tl.to(dom.errorFramePulse, { autoAlpha: 1, duration: 0.14 })
        .to(dom.errorFramePulse, { autoAlpha: 0, duration: 0.14 });
    }
  } else {
    // Bipolar damped shake on #input-shake-wrap over 0.36s
    if (dom.inputShakeWrap) {
      tl.to(dom.inputShakeWrap, { x: -9, duration: 0.06, ease: 'power1.out' }, 0)
        .to(dom.inputShakeWrap, { x: 7, duration: 0.06, ease: 'power1.inOut' }, 0.06)
        .to(dom.inputShakeWrap, { x: -5, duration: 0.06, ease: 'power1.inOut' }, 0.12)
        .to(dom.inputShakeWrap, { x: 3, duration: 0.06, ease: 'power1.inOut' }, 0.18)
        .to(dom.inputShakeWrap, { x: -1, duration: 0.06, ease: 'power1.inOut' }, 0.24)
        .to(dom.inputShakeWrap, { x: 0, duration: 0.06, ease: 'power2.out' }, 0.30);
    }

    if (dom.errorFramePulse) {
      tl.to(dom.errorFramePulse, { autoAlpha: 1, duration: 0.14 }, 0)
        .to(dom.errorFramePulse, { autoAlpha: 0, duration: 0.18 }, 0.14);
    }

    if (dom.avatarHud && (dom.avatarGlitchR || dom.avatarGlitchC)) {
      dom.avatarHud.classList.add('is-glitching');
      if (dom.avatarGlitchR) {
        tl.to(dom.avatarGlitchR, { x: -4, opacity: 0.9, duration: 0.06 }, 0)
          .to(dom.avatarGlitchR, { x: 3, opacity: 0.78, duration: 0.06 }, 0.06)
          .to(dom.avatarGlitchR, { x: -2, opacity: 0.85, duration: 0.06 }, 0.12)
          .to(dom.avatarGlitchR, { x: 0, opacity: 0.78, duration: 0.08 }, 0.18);
      }
      if (dom.avatarGlitchC) {
        tl.to(dom.avatarGlitchC, { x: 4, opacity: 0.9, duration: 0.06 }, 0)
          .to(dom.avatarGlitchC, { x: -3, opacity: 0.78, duration: 0.06 }, 0.06)
          .to(dom.avatarGlitchC, { x: 2, opacity: 0.85, duration: 0.06 }, 0.12)
          .to(dom.avatarGlitchC, { x: 0, opacity: 0.78, duration: 0.08 }, 0.18);
      }
      tl.call(clearGlitch, [], 0.26);
    }
  }

  restoreTimer = setTimeout(finish, 1400);

  return {
    kill: finish,
  };
}
