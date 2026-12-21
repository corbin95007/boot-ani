import './stage-scale.js?v=3.3.2';
import { gsap } from '../../vendor/gsap/index.js';
import { bridge } from '../../js/bridge.js';
import * as config from '../../js/config.js';
import * as displayData from '../../js/display-data.js';
import { audioEngine } from '../../js/audio-engine.js';
import { v3Audio } from './v3-audio.js?v=3.3.2';
import { v3IsoWave } from './v3-iso-wave.js?v=3.3.2';
import * as v3Timeline from './v3-timeline.js?v=3.3.2';
import * as v3Dom from './v3-dom.js?v=3.3.2';
import * as v3Shot01 from './v3-shot01.js?v=3.3.2';
import * as v3Controls from './v3-controls.js?v=3.3.2';
import { createExitEffects } from './v3-exit-effects.js?v=3.3.2';
import { createStateMachine } from './v3-state-machine.js?v=3.3.2';
import { createPreviewBar } from './v3-preview-bar.js?v=3.3.2';

async function init() {
  const cfg = await config.loadConfig();
  await audioEngine.init(cfg.audio);
  const data = await displayData.initDisplayData(cfg);

  const domEls = v3Dom.collectV3Dom();
  v3Dom.hydrateV3Dom(domEls, data, cfg);

  const urlParams = new URLSearchParams(window.location.search);
  const rawExit = urlParams.get('exit');
  const exitMode = rawExit === 'shutter' || rawExit === 'fade' || rawExit === 'mosaic'
    ? rawExit
    : (cfg.exitEffect || 'mosaic');
  const pacing = urlParams.get('mode') === 'fast' ? 'fast' : (cfg.pacing || 'full');
  const forceReduce = urlParams.get('reduce') === '1';

  const v3Config = {
    pacing,
    exitMode,
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches || forceReduce,
    allowSkip: Boolean(cfg.allowSkip),
    session: cfg.session || 'ubuntu',
    sessionTimeoutMs: cfg.sessionTimeoutMs || 8000,
    userName: data.userName,
    loginName: data.loginName,
    displayData: data
  };

  if (domEls.body) {
    domEls.body.dataset.pacing = v3Config.pacing;
  }

  v3Audio.setReducedMotion(v3Config.reducedMotion);

  v3IsoWave.init(domEls.isoCanvas);
  v3IsoWave.setExternalDriven(true);

  const coreEmblemOrbit = v3Shot01.createCoreEmblemOrbit(domEls, {
    reducedMotion: v3Config.reducedMotion
  });

  const shot01Breathing = typeof v3Shot01.createShot01Breathing === 'function'
    ? v3Shot01.createShot01Breathing(domEls, {
        reducedMotion: v3Config.reducedMotion,
        audio: v3Audio,
        uptimeSeconds: data.system?.uptimeSeconds
      })
    : null;

  const overlayEl = document.getElementById('v3-exit-overlay');
  const exitEffects = createExitEffects(overlayEl);

  const stateMachine = createStateMachine(
    v3Config,
    bridge,
    v3Dom,
    v3Audio,
    v3IsoWave,
    exitEffects,
    v3Timeline,
    coreEmblemOrbit,
    shot01Breathing
  );

  // Clean debug API surface on window.__RHINE_V3__
  window.__RHINE_V3__ = {
    getState: stateMachine.getState,
    jumpToShot: stateMachine.jumpToShot,
    seekToTime: stateMachine.seekToTime,
    seek: stateMachine.seekToTime,
    triggerPass: stateMachine.triggerPass,
    triggerFail: stateMachine.triggerFail,
    replay: stateMachine.replay,
    setMode: stateMachine.setMode,
    setExitMode: stateMachine.setExitMode,
    setReducedMotion: stateMachine.setReducedMotion,
    simulateSessionTimeout: stateMachine.simulateSessionTimeout,
    getDiagnostics: stateMachine.getDiagnostics,
    getDebugSnapshot: stateMachine.getDiagnostics,
    pause: stateMachine.pause,
    play: stateMachine.play,
    skipToDissolve: stateMachine.skipToDissolve
  };

  // Live prefers-reduced-motion synchronization via gsap.matchMedia()
  const mm = gsap.matchMedia();
  mm.add('(prefers-reduced-motion: reduce)', () => {
    stateMachine.setReducedMotion(true);
    v3Audio.setReducedMotion(true);
    return () => {
      if (!forceReduce) {
        stateMachine.setReducedMotion(false);
        v3Audio.setReducedMotion(false);
      }
    };
  });

  const isPreviewRequested = urlParams.get('preview') === '1';
  const noDrawer = urlParams.get('noDrawer') === '1';
  const isProduction = urlParams.get('production') === '1' || Boolean(bridge?.isProductionHost?.());
  if (isPreviewRequested && !noDrawer && !isProduction) {
    createPreviewBar(v3Config, stateMachine, bridge);
  }

  const controlsHandle = typeof v3Controls.initV3Controls === 'function'
    ? v3Controls.initV3Controls({
        dom: domEls,
        bridge,
        audio: v3Audio,
        stateMachine,
        coreEmblemOrbit,
        config: v3Config
      })
    : v3Controls.setupControls(domEls, {
        bridge,
        audioEngine: v3Audio,
        coreEmblemOrbit,
        getState: stateMachine.getState,
        displayData: displayData.getDisplayData(),
        onAuthSuccess: () => stateMachine.triggerPass(),
        onAuthFailure: (msg) => stateMachine.triggerFail(msg)
      });

  if (controlsHandle && typeof controlsHandle.focusPassword === 'function') {
    stateMachine.setFocusPasswordHandler(controlsHandle.focusPassword);
  }

  const forceShot = urlParams.get('shot');
  const forceTime = urlParams.get('t');

  if (forceShot) {
    document.documentElement.style.visibility = 'visible';
    stateMachine.jumpToShot(parseInt(forceShot, 10));
    return;
  }

  if (forceTime !== null) {
    document.documentElement.style.visibility = 'visible';
    stateMachine.seekToTime(Number(forceTime));
    return;
  }

  // Normal Boot -> Shot 01 Standby
  v3Dom.setChassisShotState(domEls, '01');
  document.documentElement.style.visibility = 'visible';

  const bootTl = v3Shot01.buildBootTimeline(domEls, {
    fast: false,
    reducedMotion: v3Config.reducedMotion,
    onComplete: () => {
      stateMachine.start();
      if (controlsHandle && typeof controlsHandle.focusPassword === 'function') {
        controlsHandle.focusPassword();
      } else if (domEls.passwordInput) {
        domEls.passwordInput.focus();
      }
    }
  });
  stateMachine.attachBootTimeline(bootTl);
  v3Audio.triggerBootVoiceOnReady(domEls.eqBars, () => stateMachine.getState());
  if (typeof bridge.notifyReady === 'function') bridge.notifyReady();
}

document.addEventListener('DOMContentLoaded', init);
