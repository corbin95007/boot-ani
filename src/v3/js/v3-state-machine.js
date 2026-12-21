import { gsap } from '../../vendor/gsap/index.js';
import { playAuthError } from './v3-shot01.js?v=3.3.2';
import { getActiveRafCount } from '../../js/raf-registry.js';

function flattenEls(value, out = []) {
  if (!value) return out;
  if (typeof NodeList !== 'undefined' && value instanceof NodeList) {
    for (let i = 0; i < value.length; i += 1) flattenEls(value[i], out);
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) flattenEls(value[i], out);
    return out;
  }
  if (typeof Element !== 'undefined' && value instanceof Element) {
    out.push(value);
  }
  return out;
}

function disposeErrorHandle(handle) {
  if (!handle) return;
  try {
    if (typeof handle === 'function') handle();
    else if (typeof handle.kill === 'function') handle.kill();
  } catch {
    // Ignore error handle teardown exceptions
  }
}

export function createStateMachine(
  config,
  bridge,
  domMod,
  audio,
  isoWave,
  exitEffects,
  timelineBuilder,
  coreEmblemOrbit,
  shot01Breathing = null
) {
  let state = 'BOOT'; // BOOT | STANDBY | AUTH_ERROR | AUTH_SUCCESS | DISSOLVE | COMPLETE
  let runToken = 0;
  let exiting = false;
  let masterTimeline = null;
  let bootTimeline = null;
  let currentShot = 1;
  let errorKillHandle = null;
  let errorRecoveryTimer = null;
  let focusPasswordFn = null;

  const getDom = () => domMod.collectV3Dom();

  const stopShot01Ambient = () => {
    if (shot01Breathing && typeof shot01Breathing.stop === 'function') shot01Breathing.stop();
    if (coreEmblemOrbit && typeof coreEmblemOrbit.stop === 'function') coreEmblemOrbit.stop();
  };

  const pauseShot01Ambient = () => {
    if (shot01Breathing && typeof shot01Breathing.pause === 'function') shot01Breathing.pause();
  };

  const clearErrorInternals = () => {
    if (errorRecoveryTimer !== null) {
      clearTimeout(errorRecoveryTimer);
      errorRecoveryTimer = null;
    }
    if (errorKillHandle) {
      const h = errorKillHandle;
      errorKillHandle = null;
      disposeErrorHandle(h);
    }
  };

  const killMasterTimeline = () => {
    if (masterTimeline) {
      try {
        masterTimeline.setScrubbing?.(true);
        masterTimeline.stopAmbient?.();
        masterTimeline.tl?.kill?.();
      } catch {
        // Ignore kill error
      }
      masterTimeline = null;
    }
  };

  const killBootTimeline = () => {
    if (bootTimeline) {
      try {
        bootTimeline.kill();
      } catch {
        // Ignore kill error
      }
      bootTimeline = null;
    }
  };

  const resetShot01Visuals = (domEls) => {
    if (domEls.stage) {
      gsap.set(domEls.stage, { autoAlpha: 1 });
    }
    if (domEls.previewDesktopReveal) {
      gsap.set(domEls.previewDesktopReveal, { autoAlpha: 0 });
    }

    const els = flattenEls(Object.values(domEls));
    if (els.length) {
      gsap.killTweensOf(els);
      gsap.set(els, { clearProps: 'transform,opacity,visibility,clipPath,willChange,backgroundColor,strokeOpacity' });
    }

    // Explicitly restore deterministic initial progress visuals
    if (domEls.loadingPctNum) domEls.loadingPctNum.textContent = '016';
    if (domEls.loadingRailFill) gsap.set(domEls.loadingRailFill, { scaleX: 0.16, transformOrigin: 'left center' });
    if (domEls.loadingCursorCarrier) gsap.set(domEls.loadingCursorCarrier, { xPercent: -84 });
    if (domEls.footerCenterFill) gsap.set(domEls.footerCenterFill, { scaleX: 0.16, transformOrigin: 'left center' });

    if (domEls.blueprintLayer) {
      domEls.blueprintLayer.classList.remove('is-cue-brackets', 'is-shot5-neutral');
    }
    if (domEls.shot4WhiteAnchors) {
      domEls.shot4WhiteAnchors.forEach((el) => el && el.classList.remove('is-shot4-white'));
    }
    if (domEls.hexStreamMount) {
      domEls.hexStreamMount.classList.remove('is-visible');
      domEls.hexStreamMount.dataset.hexBucket = 'off';
    }
    if (domEls.errorFramePulse) {
      gsap.set(domEls.errorFramePulse, { autoAlpha: 0 });
    }
    if (domEls.footerCenterPrompt) {
      domEls.footerCenterPrompt.style.color = '';
    }
  };

  const ensureMasterTimeline = (token = runToken) => {
    if (!masterTimeline) {
      const domEls = getDom();
      isoWave?.setExternalDriven?.(true);
      masterTimeline = timelineBuilder.buildAuthSuccessMaster(domEls, {
        mode: config.pacing || 'full',
        reducedMotion: Boolean(config.reducedMotion),
        isoWave,
        audio,
        onComplete: () => {
          api.transitionToDissolve(token);
        }
      });
    }
    return masterTimeline;
  };

  const prepareForScrub = (shotNum = null, scrubTime = null) => {
    clearErrorInternals();
    killBootTimeline();
    exiting = false;
    exitEffects?.reset?.();
    audio?.cancelPendingBootVoice?.();
    audio?.stopAll?.();

    const domEls = getDom();
    if (domEls.stage) gsap.set(domEls.stage, { autoAlpha: 1 });
    if (domEls.previewDesktopReveal) gsap.set(domEls.previewDesktopReveal, { autoAlpha: 0 });

    if (scrubTime !== null ? scrubTime > 0 : shotNum !== 1) {
      stopShot01Ambient();
    }
    isoWave?.setExternalDriven?.(true);
    state = 'AUTH_SUCCESS';
  };

  const finishComplete = (exitToken) => {
    if (exitToken !== runToken) return;
    state = 'COMPLETE';

    // Guarantee 0 active rAFs & 0 audio bed nodes in COMPLETE
    isoWave?.stop?.();
    shot01Breathing?.stop?.();
    coreEmblemOrbit?.stop?.();
    audio?.stopAll?.();

    const domEls = getDom();
    if (domEls.body) {
      domEls.body.dataset.stage = 'complete';
    }

    if (bridge?.isWebKitHost?.()) {
      bridge.startSession(config.session || 'ubuntu', { timeoutMs: config.sessionTimeoutMs || 8000 })
        .catch(() => {
          if (exitToken !== runToken) return;
          api.resetToStandby();
          api.triggerFail('SESSION START FAILED // 会话启动失败');
        });
    }
  };

  const api = {
    getState: () => state,

    canAcceptInput: () => state === 'STANDBY' || state === 'BOOT' || state === 'AUTH_ERROR',

    setFocusPasswordHandler: (fn) => {
      focusPasswordFn = typeof fn === 'function' ? fn : null;
    },

    attachBootTimeline: (tl) => {
      bootTimeline = tl || null;
    },

    clearAuthError: () => {
      clearErrorInternals();
      if (state === 'AUTH_ERROR') {
        state = 'STANDBY';
        const domEls = getDom();
        domMod.setChassisShotState(domEls, '01');
        if (domEls.footerCenterPrompt) {
          domEls.footerCenterPrompt.style.color = '';
        }
      }
    },

    getDiagnostics: () => ({
      stage: state,
      shot: currentShot,
      pacing: config.pacing || 'full',
      exitMode: config.exitMode || 'mosaic',
      reducedMotion: Boolean(config.reducedMotion),
      activeRafCount: getActiveRafCount(),
      activeBedNodes: audio?.getActiveBedNodeCount ? audio.getActiveBedNodeCount() : (audio?.getActiveBedNodes ? audio.getActiveBedNodes() : 0),
      timelineTime: masterTimeline?.tl ? masterTimeline.tl.time() : 0,
      timelineDuration: masterTimeline?.tl
        ? masterTimeline.tl.duration()
        : (timelineBuilder.TIMELINE_DURATION?.[config.pacing || 'full'] ?? 0),
      isVoicePlaying: Boolean(audio?.isVoicePlaying?.()),
      exiting
    }),

    getDebugSnapshot: () => api.getDiagnostics(),

    start: () => {
      if (state !== 'BOOT') return;
      state = 'STANDBY';
      const domEls = getDom();
      domMod.setChassisShotState(domEls, '01');
      if (!config.reducedMotion) {
        if (domEls.passwordInput?.value?.length === 0) {
          coreEmblemOrbit?.start?.();
        }
        shot01Breathing?.start?.();
      }
    },

    triggerPass: async () => {
      if (!api.canAcceptInput()) return;

      // Clear any active error before starting auth success
      if (state === 'AUTH_ERROR' || errorKillHandle) {
        api.clearAuthError();
      }

      // Immediately lock state and token so double-Enter cannot re-enter
      state = 'AUTH_SUCCESS';
      exiting = false;
      runToken += 1;
      const currentToken = runToken;

      audio?.cancelPendingBootVoice?.();
      killBootTimeline();
      pauseShot01Ambient();

      // Smoothly dock core emblem from its live orbital position (NO teleport!)
      if (coreEmblemOrbit && typeof coreEmblemOrbit.smoothDockForAuth === 'function') {
        try {
          await coreEmblemOrbit.smoothDockForAuth();
        } catch {
          // Proceed cleanly if dock promise rejects
        }
        if (currentToken !== runToken) return;
      }

      coreEmblemOrbit?.stop?.();
      shot01Breathing?.stop?.();

      const domEls = getDom();
      if (domEls.stage) gsap.set(domEls.stage, { autoAlpha: 1 });
      if (domEls.previewDesktopReveal) gsap.set(domEls.previewDesktopReveal, { autoAlpha: 0 });

      isoWave?.setExternalDriven?.(true);
      audio?.startBed?.();
      if (domEls.eqBars) audio?.startVoiceEq?.(domEls.eqBars);
      audio?.startAuthVoiceSequence?.(config.pacing || 'full', currentToken);

      killMasterTimeline();
      masterTimeline = timelineBuilder.buildAuthSuccessMaster(domEls, {
        mode: config.pacing || 'full',
        reducedMotion: Boolean(config.reducedMotion),
        isoWave,
        audio,
        onComplete: () => {
          api.transitionToDissolve(currentToken);
        }
      });

      masterTimeline.setScrubbing(false);
      masterTimeline.tl.play(0);
    },

    triggerFail: (msg = null) => {
      if (!api.canAcceptInput()) return;
      clearErrorInternals();
      state = 'AUTH_ERROR';

      audio?.cancelPendingBootVoice?.();
      const domEls = getDom();
      audio?.playAuthFailVoice?.();

      errorKillHandle = playAuthError(domEls, {
        message: msg || undefined,
        reducedMotion: Boolean(config.reducedMotion),
        onDone: () => {
          errorKillHandle = null;
        }
      });

      if (msg && domEls.footerCenterPrompt) {
        domEls.footerCenterPrompt.textContent = msg;
      }

      errorRecoveryTimer = setTimeout(() => {
        errorRecoveryTimer = null;
        if (state === 'AUTH_ERROR') {
          state = 'STANDBY';
          domMod.setChassisShotState(getDom(), '01');
          if (!config.reducedMotion && coreEmblemOrbit?.resumeIfEmpty) {
            const valLen = getDom().passwordInput?.value?.length || 0;
            if (valLen === 0) coreEmblemOrbit.resumeIfEmpty();
          }
        }
      }, 750);
    },

    transitionToDissolve: (token = undefined) => {
      if (exiting || state === 'DISSOLVE' || state === 'COMPLETE') return;
      if (token !== undefined && token !== runToken) return;

      exiting = true;
      state = 'DISSOLVE';

      // Cancel voice with CURRENT token BEFORE incrementing runToken!
      audio?.cancelVoiceSequence?.(runToken);
      runToken += 1;
      const exitToken = runToken;

      clearErrorInternals();
      killBootTimeline();
      if (masterTimeline) {
        masterTimeline.setScrubbing?.(true);
        masterTimeline.tl?.pause?.();
      }

      domMod.stopClock?.();
      isoWave?.stop?.();
      shot01Breathing?.stop?.();
      coreEmblemOrbit?.stop?.();
      audio?.stopVoiceEq?.();
      audio?.fadeOutVoice?.(150);

      const domEls = getDom();
      const mode = config.exitMode || 'mosaic';
      let durationMs = 700;
      if (config.reducedMotion) durationMs = 320;
      else if (mode === 'fade') durationMs = 350;
      else if (mode === 'shutter') durationMs = 720;
      else if (config.pacing === 'fast') durationMs = 600;

      exitEffects.run({
        mode,
        durationMs,
        reducedMotion: Boolean(config.reducedMotion),
        audio,
        onCovered: () => {
          if (exitToken !== runToken) return;
          if (domEls.stage) gsap.set(domEls.stage, { autoAlpha: 0 });
          if (!bridge?.isWebKitHost?.() && domEls.previewDesktopReveal) {
            gsap.set(domEls.previewDesktopReveal, { autoAlpha: 1 });
          }
        }
      }).then(() => {
        finishComplete(exitToken);
      });
    },

    resetToStandby: () => {
      // Cancel voice with OLD token BEFORE incrementing runToken!
      audio?.cancelVoiceSequence?.(runToken);
      runToken += 1;
      exiting = false;
      state = 'STANDBY';
      currentShot = 1;

      clearErrorInternals();
      killBootTimeline();
      killMasterTimeline();
      exitEffects?.reset?.();

      isoWave?.clear?.();
      audio?.stopAll?.();
      stopShot01Ambient();

      const domEls = getDom();
      resetShot01Visuals(domEls);

      if (domEls.passwordInput) {
        domEls.passwordInput.value = '';
      }
      domMod.renderPasswordDots?.(domEls, 0, { animateLast: false });
      domMod.setChassisShotState(domEls, '01');
      domMod.startClock?.(domEls);

      if (!config.reducedMotion) {
        coreEmblemOrbit?.start?.();
        shot01Breathing?.start?.();
      }

      if (focusPasswordFn) {
        focusPasswordFn();
      } else {
        domEls.passwordInput?.focus?.();
      }
    },

    replay: () => {
      api.resetToStandby();
    },

    jumpToShot: (shotNum) => {
      const clampedShot = Math.max(1, Math.min(5, parseInt(shotNum, 10) || 1));
      currentShot = clampedShot;

      if (clampedShot === 1) {
        api.resetToStandby();
        return;
      }

      prepareForScrub(clampedShot);
      const mt = ensureMasterTimeline(runToken);
      mt.setScrubbing(true);

      const mode = config.pacing || 'full';
      const times = timelineBuilder.SHOT_SEEK_TIMES[mode] || timelineBuilder.SHOT_SEEK_TIMES.full;
      const t = times[clampedShot] ?? 0;

      mt.tl.pause();
      mt.tl.seek(t, true);
      timelineBuilder.syncStateAtTime(t, getDom(), mode, isoWave);
    },

    seekToTime: (seconds) => {
      const t = Math.max(0, Number(seconds) || 0);
      const mode = config.pacing || 'full';
      const times = timelineBuilder.SHOT_SEEK_TIMES[mode] || timelineBuilder.SHOT_SEEK_TIMES.full;

      let resolvedShot = 1;
      for (let i = 5; i >= 1; i -= 1) {
        if (t >= (times[i] ?? 0)) {
          resolvedShot = i;
          break;
        }
      }
      currentShot = resolvedShot;

      prepareForScrub(resolvedShot, t);
      const mt = ensureMasterTimeline(runToken);
      mt.setScrubbing(true);
      mt.tl.pause();
      mt.tl.seek(t, true);
      timelineBuilder.syncStateAtTime(t, getDom(), mode, isoWave);
    },

    seek: (seconds) => api.seekToTime(seconds),

    pause: () => masterTimeline?.tl?.pause?.(),

    play: () => {
      if (!masterTimeline) return;
      masterTimeline.setScrubbing(false);
      masterTimeline.tl.play();
      timelineBuilder.syncStateAtTime(masterTimeline.tl.time(), getDom(), config.pacing || 'full', isoWave);
    },

    skipToDissolve: () => {
      if (state === 'AUTH_SUCCESS' && config.allowSkip) {
        api.transitionToDissolve(runToken);
      }
    },

    setMode: (mode) => {
      const next = mode === 'fast' ? 'fast' : 'full';
      config.pacing = next;
      if (getDom().body) getDom().body.dataset.pacing = next;
    },
    setPacing: (mode) => api.setMode(mode),

    setExitMode: (exitMode) => {
      const allowed = ['mosaic', 'shutter', 'fade'];
      config.exitMode = allowed.includes(exitMode) ? exitMode : 'mosaic';
    },
    setExitEffect: (exitMode) => api.setExitMode(exitMode),

    setReducedMotion: (val) => {
      const flag = Boolean(val);
      config.reducedMotion = flag;
      audio?.setReducedMotion?.(flag);
      coreEmblemOrbit?.setReducedMotion?.(flag);
      shot01Breathing?.setReducedMotion?.(flag);

      if (flag && state === 'STANDBY') {
        shot01Breathing?.stop?.();
        coreEmblemOrbit?.stop?.();
      } else if (!flag && state === 'STANDBY') {
        const len = getDom().passwordInput?.value?.length || 0;
        if (len === 0) coreEmblemOrbit?.start?.();
        shot01Breathing?.start?.();
      }
    },

    simulateSessionTimeout: () => {
      if (state === 'BOOT') return;
      api.resetToStandby();
      api.triggerFail('SESSION TIMEOUT // 会话超时');
    }
  };

  return api;
}
