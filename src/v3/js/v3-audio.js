import { audioEngine } from '../../js/audio-engine.js';

const STATIC_EQ_HEIGHTS = ['4px', '9px', '6px', '12px', '7px', '10px', '5px', '8px'];
const NOISE_BUFFER_SECONDS = 4;
const NOISE_XFADE_SECONDS = 0.12;
const NOISE_STANDBY_GAIN_SCALE = 0.016;
const NOISE_ACTIVE_GAIN_SCALE = 0.028;
const NOISE_BP_STANDBY_HZ = 2400;
const NOISE_BP_ACTIVE_CENTER_HZ = 2500;
const NOISE_BP_LFO_DEPTH_HZ = 400; // 2100..2900 Hz sweep
const NOISE_BP_LFO_RATE_HZ = 0.18;
const NOISE_LP_FLOOR_HZ = 110;

const PENDING_BOOT_EXCLUDE_SELECTOR =
  '#pb-pass, #pb-fail, #pb-replay, [id^="pb-shot-"], #pb-s1, #pb-s2, #pb-s3, #pb-s4, #pb-s5, #mute-btn';

let unlockListenerBound = false;
let pendingBootVoice = false;
let pendingBootEqBars = null;
let pendingBootGetState = null;
let pendingBootListenerBound = false;
let bootVoiceToken = 0;
let bootVoiceEqActive = false;
let reducedMotion = false;

let noiseBuffer = null;
let noiseBufferCtx = null;
let noiseNodes = [];
let noiseAllNodes = [];
let noiseState = null;
let bedPhase = 'silent';

function getSfxVolume() {
  return typeof audioEngine._sfxVolume === 'number' ? audioEngine._sfxVolume : 0.45;
}

function getFoleyContextAndDest() {
  if (audioEngine.isMuted?.()) return null;
  if (typeof audioEngine._ensureContext !== 'function') return null;
  const ctx = audioEngine._ensureContext(false);
  if (!ctx || ctx.state !== 'running') return null;
  const dest = typeof audioEngine._getFoleyDest === 'function'
    ? audioEngine._getFoleyDest(ctx)
    : ctx.destination;
  return { ctx, dest, vol: getSfxVolume() };
}

function isAudioRunning() {
  return Boolean(audioEngine._ctx && audioEngine._ctx.state === 'running');
}

function removeUnlockListeners() {
  if (!unlockListenerBound || typeof window === 'undefined') return;
  window.removeEventListener('pointerdown', handleSelfHealUnlock, true);
  window.removeEventListener('keydown', handleSelfHealUnlock, true);
  unlockListenerBound = false;
}

function ensureUnlockListeners() {
  if (unlockListenerBound || isAudioRunning() || typeof window === 'undefined') return;
  unlockListenerBound = true;
  window.addEventListener('pointerdown', handleSelfHealUnlock, { capture: true, passive: true });
  window.addEventListener('keydown', handleSelfHealUnlock, { capture: true, passive: true });
}

function handleSelfHealUnlock() {
  v3Audio.unlock();
}

function removePendingBootListeners() {
  if (!pendingBootListenerBound || typeof window === 'undefined') return;
  window.removeEventListener('pointerdown', handlePendingBootGesture, true);
  window.removeEventListener('keydown', handlePendingBootGesture, true);
  pendingBootListenerBound = false;
}

function isExcludedBootGesture(event) {
  const target = event?.target;
  if (target && typeof target.closest === 'function' && target.closest(PENDING_BOOT_EXCLUDE_SELECTOR)) {
    return true;
  }
  if (event?.type === 'keydown' && event.key === 'Enter' && typeof document !== 'undefined') {
    const pwdInput = document.getElementById('password-input');
    if (pwdInput && pwdInput.value && pwdInput.value.length > 0) {
      return true;
    }
  }
  return false;
}

function armPendingBootVoice(eqBars, getState) {
  pendingBootVoice = true;
  pendingBootEqBars = eqBars || pendingBootEqBars;
  if (typeof getState === 'function') {
    pendingBootGetState = getState;
  }
  if (pendingBootListenerBound || typeof window === 'undefined') return;
  pendingBootListenerBound = true;
  window.addEventListener('pointerdown', handlePendingBootGesture, { capture: true, passive: true });
  window.addEventListener('keydown', handlePendingBootGesture, { capture: true, passive: true });
}

function getOrCreateNoiseBuffer(ctx) {
  if (noiseBuffer && noiseBufferCtx === ctx) return noiseBuffer;
  const sampleRate = ctx.sampleRate || 44100;
  const totalSamples = Math.floor(sampleRate * NOISE_BUFFER_SECONDS);
  const xfadeSamples = Math.min(Math.floor(sampleRate * NOISE_XFADE_SECONDS), Math.floor(totalSamples * 0.25));
  const warmupSamples = 1024;
  const raw = new Float32Array(totalSamples + xfadeSamples);

  // Paul Kellet pink noise approximation blended with subtle white noise
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let maxAbs = 0.0001;

  for (let i = -warmupSamples; i < raw.length; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    if (i >= 0) {
      const sample = pink * 0.7 + white * 0.3;
      raw[i] = sample;
      const abs = Math.abs(sample);
      if (abs > maxAbs) maxAbs = abs;
    }
  }

  const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
  const ch = buffer.getChannelData(0);
  const norm = Math.min(1, 0.85 / maxAbs);

  for (let i = 0; i < totalSamples; i += 1) {
    ch[i] = raw[i] * norm;
  }

  // Equal-power loop seam crossfade for click-free looping
  for (let i = 0; i < xfadeSamples; i += 1) {
    const t = i / xfadeSamples;
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    const tail = raw[totalSamples + i] * norm;
    ch[i] = ch[i] * fadeIn + tail * fadeOut;
  }

  noiseBuffer = buffer;
  noiseBufferCtx = ctx;
  return buffer;
}

function stopNoiseNodesImmediate() {
  for (const gen of noiseNodes) {
    try {
      gen.stop();
    } catch {
      // Ignore already-stopped source/oscillator
    }
  }
  for (const node of noiseAllNodes) {
    try {
      node.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
  noiseNodes = [];
  noiseAllNodes = [];
  noiseState = null;
  bedPhase = 'silent';
}

function detachNoiseLfo() {
  if (!noiseState || !noiseState.lfo) return;
  const { lfo, lfoGain } = noiseState;
  noiseState.lfo = null;
  noiseState.lfoGain = null;
  try {
    lfo.stop();
  } catch {
    // Ignore already-stopped LFO
  }
  for (const n of [lfo, lfoGain]) {
    if (!n) continue;
    try {
      n.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    const idxAll = noiseAllNodes.indexOf(n);
    if (idxAll !== -1) noiseAllNodes.splice(idxAll, 1);
  }
  const idxGen = noiseNodes.indexOf(lfo);
  if (idxGen !== -1) noiseNodes.splice(idxGen, 1);
}

function attachNoiseLfo(ctx, now) {
  if (!noiseState || noiseState.lfo) return;
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.setValueAtTime(NOISE_BP_LFO_RATE_HZ, now);

  const lfoGain = ctx.createGain();
  lfoGain.gain.setValueAtTime(0, now);
  lfoGain.gain.linearRampToValueAtTime(NOISE_BP_LFO_DEPTH_HZ, now + 0.35);

  lfo.connect(lfoGain).connect(noiseState.bpFilter.frequency);
  lfo.start(now);

  noiseState.lfo = lfo;
  noiseState.lfoGain = lfoGain;
  noiseNodes.push(lfo);
  noiseAllNodes.push(lfo, lfoGain);
}

function applyNoisePhase(phase) {
  if (phase !== 'standby' && phase !== 'active') {
    stopNoiseNodesImmediate();
    return false;
  }

  if (audioEngine.isMuted?.() || audioEngine._sfxEnabled === false) {
    stopNoiseNodesImmediate();
    return false;
  }

  const sfxVol = getSfxVolume();
  if (sfxVol <= 0) {
    stopNoiseNodesImmediate();
    return false;
  }

  const ctx = audioEngine._ctx;
  if (!ctx || ctx.state !== 'running') {
    return false;
  }

  if (typeof audioEngine._ensureBuses === 'function') {
    audioEngine._ensureBuses(ctx);
  }

  const dest = audioEngine._bedBus || audioEngine._masterGain || ctx.destination;
  if (!dest) return false;

  const targetGain = Math.max(
    0.0001,
    (phase === 'active' ? NOISE_ACTIVE_GAIN_SCALE : NOISE_STANDBY_GAIN_SCALE) * sfxVol
  );
  const now = ctx.currentTime;

  try {
    if (!noiseState || noiseState.ctx !== ctx) {
      stopNoiseNodesImmediate();

      const buffer = getOrCreateNoiseBuffer(ctx);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const bpFilter = ctx.createBiquadFilter();
      bpFilter.type = 'bandpass';
      bpFilter.frequency.setValueAtTime(
        phase === 'active' ? NOISE_BP_ACTIVE_CENTER_HZ : NOISE_BP_STANDBY_HZ,
        now
      );
      bpFilter.Q.value = 0.85;

      const bpGain = ctx.createGain();
      bpGain.gain.value = 0.78;

      const lpFilter = ctx.createBiquadFilter();
      lpFilter.type = 'lowpass';
      lpFilter.frequency.setValueAtTime(NOISE_LP_FLOOR_HZ, now);
      lpFilter.Q.value = 0.7;

      const lpGain = ctx.createGain();
      lpGain.gain.value = 0.45;

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, now);
      noiseGain.gain.linearRampToValueAtTime(targetGain, now + (phase === 'active' ? 0.32 : 0.45));

      source.connect(bpFilter).connect(bpGain).connect(noiseGain);
      source.connect(lpFilter).connect(lpGain).connect(noiseGain);
      noiseGain.connect(dest);

      source.start(now);

      noiseNodes = [source];
      noiseAllNodes = [source, bpFilter, bpGain, lpFilter, lpGain, noiseGain];
      noiseState = {
        ctx,
        source,
        bpFilter,
        bpGain,
        lpFilter,
        lpGain,
        noiseGain,
        lfo: null,
        lfoGain: null
      };

      if (phase === 'active') {
        attachNoiseLfo(ctx, now);
      }

      bedPhase = phase;
      return true;
    }

    // Smoothly transition existing noise bed between standby and active
    const gainParam = noiseState.noiseGain.gain;
    gainParam.cancelScheduledValues(now);
    gainParam.setValueAtTime(Math.max(0.0001, gainParam.value), now);
    gainParam.linearRampToValueAtTime(targetGain, now + 0.35);

    const freqParam = noiseState.bpFilter.frequency;
    freqParam.cancelScheduledValues(now);
    freqParam.setValueAtTime(freqParam.value, now);

    if (phase === 'active') {
      freqParam.linearRampToValueAtTime(NOISE_BP_ACTIVE_CENTER_HZ, now + 0.3);
      attachNoiseLfo(ctx, now);
    } else {
      detachNoiseLfo();
      freqParam.linearRampToValueAtTime(NOISE_BP_STANDBY_HZ, now + 0.3);
    }

    bedPhase = phase;
    return true;
  } catch {
    stopNoiseNodesImmediate();
    return false;
  }
}

function playSynthTone({ type = 'triangle', fStart, fEnd, dur = 0.04, gainScale = 0.05, filterFreq = 0, filterType = 'lowpass' }) {
  const env = getFoleyContextAndDest();
  if (!env) return;
  const { ctx, dest, vol } = env;
  const now = ctx.currentTime;

  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(fStart, now);
    if (fEnd && fEnd !== fStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, fEnd), now + dur);
    }

    const peak = Math.max(0.0001, gainScale * vol);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + Math.min(0.006, dur * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    if (filterFreq > 0) {
      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(filterFreq, now);
      osc.connect(filter).connect(gain).connect(dest);
    } else {
      osc.connect(gain).connect(dest);
    }

    osc.start(now);
    osc.stop(now + dur + 0.01);
  } catch {
    // Graceful no-op when audio graph is unavailable
  }
}

function runBootVoiceAndHum(eqBars, getState, myToken) {
  if (v3Audio.isMuted() || myToken !== bootVoiceToken) {
    return Promise.resolve({ played: false, skipped: true });
  }

  if (typeof audioEngine.playBootHum === 'function') {
    audioEngine.playBootHum();
  }

  if (eqBars && isAudioRunning() && !reducedMotion) {
    bootVoiceEqActive = true;
    v3Audio.startVoiceEq(eqBars);
  }

  const playProm = audioEngine.playVoice
    ? audioEngine.playVoice('01_access_required')
    : Promise.resolve({ played: false, skipped: true });

  return playProm.then((res) => {
    if (myToken !== bootVoiceToken) return res;
    if (bootVoiceEqActive && !v3Audio.isVoicePlaying()) {
      bootVoiceEqActive = false;
      v3Audio.stopVoiceEq();
    }
    if (res?.blocked) {
      armPendingBootVoice(eqBars, getState);
    }
    return res;
  }).catch(() => {
    if (myToken === bootVoiceToken && bootVoiceEqActive) {
      bootVoiceEqActive = false;
      v3Audio.stopVoiceEq();
    }
    return { played: false, error: true };
  });
}

function handlePendingBootGesture(event) {
  if (!pendingBootVoice) {
    removePendingBootListeners();
    return;
  }

  const curState = typeof pendingBootGetState === 'function' ? pendingBootGetState() : 'STANDBY';
  if (curState !== 'BOOT' && curState !== 'STANDBY') {
    v3Audio.cancelPendingBootVoice();
    return;
  }

  if (isExcludedBootGesture(event)) {
    return;
  }

  const eqBars = pendingBootEqBars;
  const getState = pendingBootGetState;

  if (v3Audio.isMuted()) {
    v3Audio.cancelPendingBootVoice();
    return;
  }

  // Clear pending state synchronously and unlock AudioContext synchronously in gesture
  v3Audio.cancelPendingBootVoice();
  const myToken = bootVoiceToken;
  const unlockProm = v3Audio.unlock();

  const shouldProceed = () => {
    if (myToken !== bootVoiceToken || v3Audio.isMuted()) return false;
    const s = typeof getState === 'function' ? getState() : 'STANDBY';
    return s === 'BOOT' || s === 'STANDBY';
  };

  if (isAudioRunning()) {
    if (shouldProceed()) {
      v3Audio.startStandbyNoise();
      runBootVoiceAndHum(eqBars, getState, myToken);
    }
    return;
  }

  // Start <audio> playback synchronously inside gesture handler to retain user activation
  let voiceFinished = false;
  const playProm = audioEngine.playVoice
    ? audioEngine.playVoice('01_access_required')
    : Promise.resolve({ played: false, skipped: true });

  playProm.then((res) => {
    voiceFinished = true;
    if (myToken !== bootVoiceToken) return;
    if (bootVoiceEqActive && !v3Audio.isVoicePlaying()) {
      bootVoiceEqActive = false;
      v3Audio.stopVoiceEq();
    }
    if (res?.blocked) {
      armPendingBootVoice(eqBars, getState);
    }
  }).catch(() => {
    voiceFinished = true;
    if (myToken === bootVoiceToken && bootVoiceEqActive) {
      bootVoiceEqActive = false;
      v3Audio.stopVoiceEq();
    }
  });

  if (unlockProm && typeof unlockProm.then === 'function') {
    unlockProm.then(() => {
      if (!shouldProceed() || !isAudioRunning()) return;
      v3Audio.startStandbyNoise();
      if (typeof audioEngine.playBootHum === 'function') {
        audioEngine.playBootHum();
      }
      if (!voiceFinished && eqBars && v3Audio.isVoicePlaying() && !reducedMotion) {
        bootVoiceEqActive = true;
        v3Audio.startVoiceEq(eqBars);
      }
    }).catch(() => {});
  }
}

export const v3Audio = {
  // Lifecycle & Unlock
  unlock() {
    audioEngine._unlocked = true;
    try {
      if (typeof window === 'undefined') return Promise.resolve();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return Promise.resolve();

      if (!audioEngine._ctx) {
        audioEngine._ctx = new AudioCtx();
      }

      const ctx = audioEngine._ctx;
      const finalize = () => {
        if (ctx && ctx.state === 'running') {
          if (typeof audioEngine._ensureBuses === 'function') {
            audioEngine._ensureBuses(ctx);
          }
          removeUnlockListeners();
        } else {
          ensureUnlockListeners();
        }
      };

      if (ctx && ctx.state === 'running') {
        finalize();
        return Promise.resolve();
      }

      // Keep self-healing capture-phase listeners active until ctx.state === 'running'
      ensureUnlockListeners();

      if (ctx && ctx.state === 'suspended') {
        return ctx.resume().then(finalize).catch(() => {
          ensureUnlockListeners();
        });
      }
      finalize();
      return Promise.resolve();
    } catch {
      ensureUnlockListeners();
      return Promise.resolve();
    }
  },

  isRunning: () => isAudioRunning(),
  isUnlocked: () => Boolean(audioEngine._unlocked && isAudioRunning()),

  isMuted: () => Boolean(audioEngine.isMuted?.()),
  setMuted(muted) {
    const flag = Boolean(muted);
    if (flag) {
      stopNoiseNodesImmediate();
      if (bootVoiceEqActive) {
        bootVoiceEqActive = false;
      }
    }
    return audioEngine.setMuted?.(flag);
  },
  toggleMute() {
    const next = !this.isMuted();
    this.setMuted(next);
    return next;
  },

  isVoicePlaying: () => Boolean(audioEngine._activePlayback),

  // Ambient Bed, Tech White-Noise Layer & Live EQ
  startStandbyNoise: () => applyNoisePhase('standby'),
  setBedPhase: (phase) => applyNoisePhase(phase),
  getBedPhase: () => bedPhase,

  startBed() {
    const ok = audioEngine.startBed ? audioEngine.startBed() : false;
    const noiseOk = applyNoisePhase('active');
    return Boolean(ok || noiseOk);
  },

  stopBed(fadeMs = 0) {
    stopNoiseNodesImmediate();
    audioEngine.stopBed?.(fadeMs);
  },

  getActiveBedNodeCount: () =>
    (audioEngine.getActiveBedNodeCount ? audioEngine.getActiveBedNodeCount() : 0) + noiseNodes.length,
  getActiveBedNodes: () =>
    (audioEngine.getActiveBedNodeCount ? audioEngine.getActiveBedNodeCount() : 0) + noiseNodes.length,

  setReducedMotion(flag) {
    reducedMotion = Boolean(flag);
    if (reducedMotion) {
      bootVoiceEqActive = false;
      this.stopVoiceEq();
    }
  },

  startVoiceEq(eqBars) {
    if (reducedMotion) {
      bootVoiceEqActive = false;
      this.stopVoiceEq();
      if (eqBars) this.resetEqBarsStatic(eqBars);
      return;
    }
    if (audioEngine.startVoiceEq) {
      audioEngine.startVoiceEq(eqBars);
    }
  },
  stopVoiceEq() {
    bootVoiceEqActive = false;
    if (audioEngine.stopVoiceEq) {
      audioEngine.stopVoiceEq();
    }
  },
  resetEqBarsStatic(eqBars) {
    if (!eqBars) return;
    const bars = Array.from(eqBars.children || []);
    for (let i = 0; i < bars.length; i += 1) {
      bars[i].style.height = STATIC_EQ_HEIGHTS[i % STATIC_EQ_HEIGHTS.length];
    }
  },

  cancelPendingBootVoice() {
    pendingBootVoice = false;
    pendingBootEqBars = null;
    pendingBootGetState = null;
    bootVoiceToken += 1;
    bootVoiceEqActive = false;
    removePendingBootListeners();
  },

  stopAll() {
    this.cancelPendingBootVoice();
    stopNoiseNodesImmediate();
    try {
      audioEngine.cancelVoiceSequence?.();
      audioEngine.stopVoice?.();
      audioEngine.stopVoiceEq?.();
      audioEngine.stopBed?.(0);
      audioEngine.restoreFromSilence?.(0);
    } catch {
      // Ignore shutdown errors
    }
  },

  // Dynamic Bus Control
  silenceDrop: (ms = 220) => audioEngine.silenceDrop?.(ms),
  restoreFromSilence(ms = 120) {
    if (typeof audioEngine.restoreFromSilence === 'function') {
      audioEngine.restoreFromSilence(ms);
      return;
    }
    audioEngine._silenceDropped = false;
    const ctx = audioEngine._ctx;
    const bus = audioEngine._ambientSilenceBus;
    if (!ctx || ctx.state !== 'running' || !bus) return;
    try {
      const now = ctx.currentTime;
      const gainParam = bus.gain;
      gainParam.cancelScheduledValues(now);
      const current = Math.max(0.0001, gainParam.value);
      gainParam.setValueAtTime(current, now);
      if (ms <= 0) {
        gainParam.setValueAtTime(1.0, now);
      } else {
        gainParam.exponentialRampToValueAtTime(1.0, now + ms / 1000);
      }
    } catch {
      // Ignore automation error
    }
  },
  fadeOutVoice: (ms = 150) => (audioEngine.fadeOutVoice ? audioEngine.fadeOutVoice(ms) : Promise.resolve()),

  // Procedural UI & Timeline Cues
  playBootSequence(eqBars, getState = null) {
    if (this.isMuted()) return Promise.resolve({ played: false, skipped: true });
    bootVoiceToken += 1;
    const myToken = bootVoiceToken;
    if (!isAudioRunning()) {
      armPendingBootVoice(eqBars, getState);
      return Promise.resolve({ played: false, blocked: true });
    }
    return runBootVoiceAndHum(eqBars, getState, myToken);
  },

  triggerBootVoiceOnReady(eqBars, getState) {
    if (this.isMuted()) return Promise.resolve({ played: false, skipped: true });

    const unlockProm = this.unlock();
    const myToken = (bootVoiceToken += 1);

    const canPlayBoot = () => {
      if (myToken !== bootVoiceToken || this.isMuted()) return false;
      const s = typeof getState === 'function' ? getState() : 'BOOT';
      return s === 'BOOT' || s === 'STANDBY';
    };

    if (isAudioRunning()) {
      if (canPlayBoot()) {
        this.startStandbyNoise();
        return runBootVoiceAndHum(eqBars, getState, myToken);
      }
      return Promise.resolve({ played: false, skipped: true });
    }

    // Arm gesture fallback immediately without awaiting a potentially suspended resume()
    armPendingBootVoice(eqBars, getState);

    // If autoplay policy permits running without gesture (e.g. WebKit host / flag), fire once
    if (unlockProm && typeof unlockProm.then === 'function') {
      unlockProm.then(() => {
        if (!pendingBootVoice || !isAudioRunning() || !canPlayBoot()) return;
        this.cancelPendingBootVoice();
        const freshToken = bootVoiceToken;
        this.startStandbyNoise();
        runBootVoiceAndHum(eqBars, getState, freshToken);
      }).catch(() => {});
    }

    return Promise.resolve({ played: false, deferred: true });
  },

  playKeyTick: () => audioEngine.playKeyTick?.(),

  playBackspaceTick() {
    if (this.isMuted()) return;
    playSynthTone({ type: 'triangle', fStart: 1080, fEnd: 480, dur: 0.022, gainScale: 0.036 });
  },

  playHoverUI() {
    if (this.isMuted() || !audioEngine._unlocked) return;
    playSynthTone({ type: 'sine', fStart: 2200, fEnd: 1800, dur: 0.014, gainScale: 0.018 });
  },

  playAuthFail: () => audioEngine.playErrorAlert?.(),
  playAuthFailVoice() {
    this.cancelPendingBootVoice();
    if (this.isMuted()) return Promise.resolve({ played: false, skipped: true });
    audioEngine.playErrorAlert?.();
    return audioEngine.playVoice
      ? audioEngine.playVoice('err_access_denied', { replace: true })
      : Promise.resolve({ played: false, skipped: true });
  },
  playError: () => audioEngine.playErrorAlert?.(),
  playErrorAlert: () => audioEngine.playErrorAlert?.(),

  playAuthSuccess() {
    if (this.isMuted()) return;
    audioEngine.playRelayClick?.();
    playSynthTone({ type: 'triangle', fStart: 660, fEnd: 990, dur: 0.14, gainScale: 0.06, filterFreq: 2600 });
  },

  playRelayClick: () => audioEngine.playRelayClick?.(),
  playScanLaserSweep: () => audioEngine.playScanLaserSweep?.(),
  playServoSweep: () => audioEngine.playServoSweep?.(),
  playOpticalRelease: () => audioEngine.playOpticalRelease?.(),
  playSubPressureLock: () => audioEngine.playSubPressureLock?.(),
  playHexGrain: () => audioEngine.playHexGrain?.(),
  playDissolveSweep: (durationMs = 700) => audioEngine.playDissolveSweep?.(durationMs),

  playSlashImpact() {
    if (this.isMuted()) return;
    audioEngine.playOpticalRelease?.();
    audioEngine.playServoSweep?.();
    playSynthTone({ type: 'sine', fStart: 145, fEnd: 44, dur: 0.22, gainScale: 0.16 });
    audioEngine.playHexGrain?.();
  },

  playAxialRelease() {
    if (this.isMuted()) return;
    audioEngine.playOpticalRelease?.();
    audioEngine.playRelayClick?.();
    playSynthTone({ type: 'sine', fStart: 520, fEnd: 260, dur: 0.28, gainScale: 0.045, filterFreq: 1600 });
  },

  // Voice Sequencer
  playVoice: (id, opts) => (audioEngine.playVoice ? audioEngine.playVoice(id, opts) : Promise.resolve()),

  playWelcomeVoice(eqBars) {
    if (this.isMuted()) return Promise.resolve({ played: false, skipped: true });
    if (eqBars && isAudioRunning() && !reducedMotion) {
      this.startVoiceEq(eqBars);
    }
    return audioEngine.playVoice
      ? audioEngine.playVoice('06_welcome', { replace: true })
      : Promise.resolve({ played: false, skipped: true });
  },

  startAuthVoiceSequence(mode, token) {
    this.cancelPendingBootVoice();
    if (!audioEngine.playVoiceSequence) return Promise.resolve();
    const ids = mode === 'fast'
      ? ['02_id_confirmed']
      : ['02_id_confirmed', '03_request_received', '04_start_processing', '05_permission_authorized'];
    return audioEngine.playVoiceSequence(ids, { gapMs: 150, token });
  },

  cancelVoiceSequence(token) {
    if (typeof audioEngine.cancelVoiceSequence === 'function') {
      audioEngine.cancelVoiceSequence(token);
    }
  }
};
