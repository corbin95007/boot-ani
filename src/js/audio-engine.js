/**
 * Offline English Female Voice (.ogg) + Layered Web Audio API Soundstage Engine (v3).
 *
 * Bus topology (P1-10 / D-3 / D-6 / D-7 / D-8):
 *   [Foley SFX] ---> foleyBus (duck gain) ----\
 *                                               +--> ambientSilenceBus (silenceDrop gain) --\
 *   [Bed Synth] ---> bedBus   (duck gain) ----/                                             +--> masterGain -> destination
 *   [Voice]     ---> analyser -> voiceBus (fade gain) --------------------------------------/
 *
 * - Silence drop (-30dB) attenuates only foleyBus & bedBus via ambientSilenceBus, never voiceBus.
 * - Sidechain-style gain automation (duck) modulates foleyBus & bedBus independently of silenceDrop.
 * - Non-preemptive voice playback + ended-event-driven playVoiceSequence (P0-5).
 * - Graceful no-op fallback when AudioContext is suspended/unavailable or manifest fetch fails (D-5).
 */

import { cancelRaf, requestRaf } from './raf-registry.js';

const FALLBACK_TRACKS = [
  { id: '01_access_required', file: 'assets/voice/01_access_required.ogg', text: 'Access permission required.', duration_ms: 1493 },
  { id: '02_id_confirmed', file: 'assets/voice/02_id_confirmed.ogg', text: 'Operator identity confirmed.', duration_ms: 1696 },
  { id: '03_request_received', file: 'assets/voice/03_request_received.ogg', text: 'Session request received.', duration_ms: 1423 },
  { id: '04_start_processing', file: 'assets/voice/04_start_processing.ogg', text: 'Loading security modules.', duration_ms: 1578 },
  { id: '05_permission_authorized', file: 'assets/voice/05_permission_authorized.ogg', text: 'System permission authorized.', duration_ms: 1635 },
  { id: '06_welcome', file: 'assets/voice/06_welcome.ogg', text: 'Welcome back, operator.', duration_ms: 1441 },
  { id: 'err_access_denied', file: 'assets/voice/err_access_denied.ogg', text: 'Verification failed. Access denied.', duration_ms: 3123 }
];

const STATIC_EQ_HEIGHTS = ['4px', '9px', '6px', '12px', '7px', '10px', '5px', '8px'];
const DUCK_ATTENUATION = 0.35;
const DUCK_ATTACK_TAU = 0.04;
const DUCK_RELEASE_TAU = 0.22;
const SILENCE_DROP_GAIN = 0.03; // ~ -30.5 dB
const BED_FUNDAMENTAL_HZ = 52;
const BED_HARMONIC_HZ = 104;
const BED_LOWPASS_HZ = 180;
const BED_FADE_IN_SEC = 0.32;

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

class AudioEngine {
  constructor() {
    this._tracks = new Map();
    this._audioEls = new Map();
    this._connectedEls = new WeakSet();

    this._ctx = null;
    this._busesCtx = null;
    this._masterGain = null;
    this._ambientSilenceBus = null;
    this._foleyBus = null;
    this._bedBus = null;
    this._voiceBus = null;
    this._analyser = null;
    this._freqData = null;

    this._eqEl = null;
    this._eqActive = false;
    this._eqRafId = null;

    this._muted = false;
    this._voiceEnabled = true;
    this._sfxEnabled = true;
    this._voiceVolume = 0.9;
    this._sfxVolume = 0.45;

    this._ducked = false;
    this._silenceDropped = false;

    this._bed = null;
    this._fadingBeds = new Set();

    this._activePlayback = null;
    this._voiceQueue = [];
    this._voicePlaybackLog = [];
    this._sequenceToken = 0;
    this._activeCallerToken = null;
    this._sequenceGapTimer = null;
    this._sequenceGapResolve = null;

    this._isFadingOutVoice = false;
    this._fadeOutPromise = null;
    this._fadeOutResolve = null;
    this._fadeOutTimer = null;
    this._fadeStepTimer = null;

    this._voiceCallbacks = new Set();
    this._unlocked = false;
    this._manifestLoaded = false;

    for (const track of FALLBACK_TRACKS) {
      this._tracks.set(track.id, track);
    }

    this._syncGlobalVoiceLog();
    this._bindUnlock();
  }

  _bindUnlock() {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      this._unlocked = true;
      if (this._ctx && this._ctx.state === 'suspended') {
        this._ctx.resume().then(() => {
          if (this._ctx && this._ctx.state === 'running') {
            this._ensureBuses(this._ctx);
          }
        }).catch(() => {});
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
  }

  _syncGlobalVoiceLog() {
    if (typeof window !== 'undefined') {
      window.__GREETER_VOICE_LOG__ = this._voicePlaybackLog.slice();
    }
  }

  _recordVoiceLog(entry) {
    const frozen = Object.freeze({
      id: entry.id,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      currentTime: round3(entry.currentTime),
      duration: round3(entry.duration),
      completed: Boolean(entry.completed),
      truncated: Boolean(entry.truncated)
    });
    this._voicePlaybackLog.push(frozen);
    if (this._voicePlaybackLog.length > 200) {
      this._voicePlaybackLog.shift();
    }
    this._syncGlobalVoiceLog();
  }

  /**
   * Read-only snapshot of voice playback telemetry for assertions & diagnostics.
   */
  getVoicePlaybackLog() {
    return this._voicePlaybackLog.slice();
  }

  clearVoicePlaybackLog() {
    this._voicePlaybackLog = [];
    this._syncGlobalVoiceLog();
  }

  /**
   * Load voice metadata from assets/voice/manifest.json without blocking visuals (D-5).
   */
  async loadVoiceManifest(url = './assets/voice/manifest.json') {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.tracks)) {
          for (const t of data.tracks) {
            if (t && t.id && t.file) {
              this._tracks.set(t.id, t);
            }
          }
          this._manifestLoaded = true;
        }
      }
    } catch {
      // Silently retain embedded fallback manifest metadata (D-5)
    }
    return this.getManifestSummary();
  }

  async init(audioConfig = {}) {
    this.configure(audioConfig);
    await this.loadVoiceManifest('./assets/voice/manifest.json');

    if (typeof Audio !== 'undefined') {
      for (const track of this._tracks.values()) {
        if (!this._audioEls.has(track.id)) {
          const el = new Audio(`./${track.file.replace(/^\.\//, '')}`);
          el.preload = 'auto';
          el.volume = this._muted ? 0 : this._voiceVolume;
          this._audioEls.set(track.id, el);
        }
      }
    }
  }

  configure(audioConfig = {}) {
    if (typeof audioConfig.voiceEnabled === 'boolean') {
      this._voiceEnabled = audioConfig.voiceEnabled;
    }
    if (typeof audioConfig.sfxEnabled === 'boolean') {
      this._sfxEnabled = audioConfig.sfxEnabled;
    }
    if (typeof audioConfig.voiceVolume === 'number') {
      this._voiceVolume = Math.min(1, Math.max(0, audioConfig.voiceVolume));
    }
    if (typeof audioConfig.sfxVolume === 'number') {
      this._sfxVolume = Math.min(1, Math.max(0, audioConfig.sfxVolume));
    }
    for (const el of this._audioEls.values()) {
      el.volume = this._muted ? 0 : this._voiceVolume;
    }
  }

  onVoiceStateChange(cb) {
    this._voiceCallbacks.add(cb);
    return () => this._voiceCallbacks.delete(cb);
  }

  _emitVoiceState(isPlaying, trackId = null) {
    for (const cb of this._voiceCallbacks) {
      try {
        cb(isPlaying, trackId);
      } catch {
        // Ignore callback exceptions
      }
    }
  }

  getTrackDurationMs(trackId) {
    const track = this._tracks.get(trackId);
    return track ? Number(track.duration_ms) || 1600 : 1600;
  }

  getSequenceDurationMs(ids = [], gapMs = 150) {
    if (!Array.isArray(ids) || ids.length === 0) return 0;
    const gap = Math.max(0, Number(gapMs) || 0);
    let total = 0;
    for (let i = 0; i < ids.length; i += 1) {
      total += this.getTrackDurationMs(ids[i]);
      if (i < ids.length - 1) total += gap;
    }
    return total;
  }

  getManifestSummary() {
    return Array.from(this._tracks.values()).map((t) => ({
      id: t.id,
      duration_ms: t.duration_ms,
      text: t.text
    }));
  }

  isMuted() {
    return this._muted;
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    if (this._masterGain && this._ctx) {
      try {
        const t = this._ctx.currentTime;
        this._masterGain.gain.cancelScheduledValues(t);
        this._masterGain.gain.setValueAtTime(this._muted ? 0 : 1, t);
      } catch {
        // Ignore gain errors
      }
    }
    if (this._muted) {
      this.stopBed(0);
      this.stopVoice();
      this.stopVoiceEq();
    }
    for (const el of this._audioEls.values()) {
      el.volume = this._muted ? 0 : this._voiceVolume;
    }
    return this._muted;
  }

  /* ========================================================================
     Web Audio Bus Topology, Ducking, Silence Drop & Bed Synthesis
     ======================================================================== */

  _ensureContext(allowSfxBypass = false) {
    if (this._muted) return null;
    if (!allowSfxBypass && !this._sfxEnabled) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._ctx) {
      try {
        this._ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this._ctx.state === 'suspended' && this._unlocked) {
      this._ctx.resume().catch(() => {});
    }
    if (this._ctx.state !== 'running') return null;
    this._ensureBuses(this._ctx);
    return this._ctx;
  }

  _ensureBuses(ctx) {
    if (!ctx) return false;
    if (this._busesCtx === ctx && this._masterGain && this._foleyBus && this._bedBus && this._voiceBus) {
      return true;
    }
    try {
      const masterGain = ctx.createGain();
      masterGain.gain.value = this._muted ? 0 : 1.0;
      masterGain.connect(ctx.destination);

      const ambientSilenceBus = ctx.createGain();
      ambientSilenceBus.gain.value = this._silenceDropped ? SILENCE_DROP_GAIN : 1.0;
      ambientSilenceBus.connect(masterGain);

      const duckVal = this._ducked ? DUCK_ATTENUATION : 1.0;
      const foleyBus = ctx.createGain();
      foleyBus.gain.value = duckVal;
      foleyBus.connect(ambientSilenceBus);

      const bedBus = ctx.createGain();
      bedBus.gain.value = duckVal;
      bedBus.connect(ambientSilenceBus);

      const voiceBus = ctx.createGain();
      voiceBus.gain.value = 1.0;
      voiceBus.connect(masterGain);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.62;
      analyser.connect(voiceBus);

      this._busesCtx = ctx;
      this._masterGain = masterGain;
      this._ambientSilenceBus = ambientSilenceBus;
      this._foleyBus = foleyBus;
      this._bedBus = bedBus;
      this._voiceBus = voiceBus;
      this._analyser = analyser;
      this._freqData = new Uint8Array(analyser.frequencyBinCount);
      return true;
    } catch {
      return false;
    }
  }

  _getFoleyDest(ctx) {
    this._ensureBuses(ctx);
    return this._foleyBus || ctx.destination;
  }

  _resetVoiceBusGain() {
    if (!this._ctx || !this._voiceBus) return;
    try {
      const t = this._ctx.currentTime;
      this._voiceBus.gain.cancelScheduledValues(t);
      this._voiceBus.gain.setValueAtTime(1.0, t);
    } catch {
      // Ignore gain reset errors
    }
  }

  _connectVoiceElement(el) {
    if (!el || this._muted || !this._voiceEnabled) return false;
    const ctx = this._ensureContext(true);
    if (!ctx || ctx.state !== 'running' || !this._analyser || !this._voiceBus) {
      return false;
    }
    if (!this._connectedEls.has(el)) {
      try {
        const source = ctx.createMediaElementSource(el);
        source.connect(this._analyser);
        this._connectedEls.add(el);
      } catch {
        // Element may already be bound or restricted by media policy
        return false;
      }
    }
    return true;
  }

  /**
   * Gain-automation ducking (P1-10 / D-6 / D-8): attenuates foleyBus & bedBus during speech.
   * Does not interfere with silenceDrop (which modulates downstream ambientSilenceBus).
   */
  duck(on) {
    this._ducked = Boolean(on);
    const ctx = this._ctx;
    if (!ctx || ctx.state !== 'running' || !this._foleyBus || !this._bedBus) {
      return this._ducked;
    }
    const now = ctx.currentTime;
    const target = this._ducked ? DUCK_ATTENUATION : 1.0;
    const tau = this._ducked ? DUCK_ATTACK_TAU : DUCK_RELEASE_TAU;
    for (const bus of [this._foleyBus, this._bedBus]) {
      try {
        bus.gain.cancelScheduledValues(now);
        bus.gain.setValueAtTime(bus.gain.value, now);
        bus.gain.setTargetAtTime(target, now, tau);
      } catch {
        // Ignore automation error
      }
    }
    return this._ducked;
  }

  /**
   * Dramatic pre-welcome silence drop (P1-9 / D-3): ramps bedBus & foleyBus to -30dB (~0.03).
   * Strictly leaves voiceBus untouched so speech remains clear.
   */
  silenceDrop(fadeMs = 280) {
    this._silenceDropped = true;
    const ctx = this._ctx;
    if (!ctx || ctx.state !== 'running' || !this._ambientSilenceBus) {
      return;
    }
    const now = ctx.currentTime;
    const gainParam = this._ambientSilenceBus.gain;
    try {
      gainParam.cancelScheduledValues(now);
      const current = Math.max(0.0001, gainParam.value);
      gainParam.setValueAtTime(current, now);
      if (fadeMs <= 0) {
        gainParam.setValueAtTime(SILENCE_DROP_GAIN, now);
      } else {
        gainParam.exponentialRampToValueAtTime(SILENCE_DROP_GAIN, now + fadeMs / 1000);
      }
    } catch {
      // Ignore automation error
    }
  }

  /**
   * Restore ambient buses after silenceDrop without overwriting active duck state.
   */
  restoreFromSilence(fadeMs = 240) {
    this._silenceDropped = false;
    const ctx = this._ctx;
    if (!ctx || ctx.state !== 'running' || !this._ambientSilenceBus) {
      return;
    }
    const now = ctx.currentTime;
    const gainParam = this._ambientSilenceBus.gain;
    try {
      gainParam.cancelScheduledValues(now);
      const current = Math.max(0.0001, gainParam.value);
      gainParam.setValueAtTime(current, now);
      if (fadeMs <= 0) {
        gainParam.setValueAtTime(1.0, now);
      } else {
        gainParam.exponentialRampToValueAtTime(1.0, now + fadeMs / 1000);
      }
    } catch {
      // Ignore automation error
    }
  }

  restore(fadeMs = 240) {
    return this.restoreFromSilence(fadeMs);
  }

  /**
   * Continuous low-level sub-ambient bed (52Hz sine + 104Hz low-level triangle through 180Hz LPF).
   */
  startBed() {
    if (this._bed && this._bed.active) return true;
    const ctx = this._ensureContext();
    if (!ctx || !this._bedBus) return false;

    try {
      const now = ctx.currentTime;
      const bedEnv = ctx.createGain();
      const level = Math.max(0.0001, 0.11 * this._sfxVolume);
      bedEnv.gain.setValueAtTime(0.0001, now);
      bedEnv.gain.linearRampToValueAtTime(level, now + BED_FADE_IN_SEC);

      const lpFilter = ctx.createBiquadFilter();
      lpFilter.type = 'lowpass';
      lpFilter.frequency.setValueAtTime(BED_LOWPASS_HZ, now);
      lpFilter.Q.value = 0.7;

      const fundOsc = ctx.createOscillator();
      fundOsc.type = 'sine';
      fundOsc.frequency.setValueAtTime(BED_FUNDAMENTAL_HZ, now);
      const fundGain = ctx.createGain();
      fundGain.gain.value = 1.0;

      const harmOsc = ctx.createOscillator();
      harmOsc.type = 'triangle';
      harmOsc.frequency.setValueAtTime(BED_HARMONIC_HZ, now);
      const harmGain = ctx.createGain();
      harmGain.gain.value = 0.28;

      fundOsc.connect(fundGain).connect(lpFilter);
      harmOsc.connect(harmGain).connect(lpFilter);
      lpFilter.connect(bedEnv).connect(this._bedBus);

      fundOsc.start(now);
      harmOsc.start(now);

      this._bed = {
        active: true,
        stopTimer: null,
        fundOsc,
        harmOsc,
        fundGain,
        harmGain,
        lpFilter,
        bedEnv
      };
      return true;
    } catch {
      this._bed = null;
      return false;
    }
  }

  _disposeBedNodes(bed) {
    if (!bed) return;
    if (bed.stopTimer !== null) {
      clearTimeout(bed.stopTimer);
      bed.stopTimer = null;
    }
    this._fadingBeds.delete(bed);
    bed.active = false;
    for (const osc of [bed.fundOsc, bed.harmOsc]) {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillator
      }
      try {
        osc.disconnect();
      } catch {
        // Ignore disconnect error
      }
    }
    for (const node of [bed.fundGain, bed.harmGain, bed.lpFilter, bed.bedEnv]) {
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect error
      }
    }
  }

  /**
   * Smoothly fade out and stop/disconnect bed oscillators (0 active nodes in COMPLETE & STANDBY).
   */
  stopBed(fadeMs = 300) {
    const ms = Math.max(0, Number(fadeMs) || 0);

    if (ms <= 0) {
      if (this._bed) {
        const bed = this._bed;
        this._bed = null;
        this._disposeBedNodes(bed);
      }
      for (const fading of Array.from(this._fadingBeds)) {
        this._disposeBedNodes(fading);
      }
      return;
    }

    if (!this._bed) return;
    const bed = this._bed;
    this._bed = null;
    this._fadingBeds.add(bed);

    const ctx = this._ctx;
    if (ctx && ctx.state === 'running') {
      try {
        const now = ctx.currentTime;
        const fadeSec = ms / 1000;
        bed.bedEnv.gain.cancelScheduledValues(now);
        const current = Math.max(0.0001, bed.bedEnv.gain.value);
        bed.bedEnv.gain.setValueAtTime(current, now);
        bed.bedEnv.gain.linearRampToValueAtTime(0.0001, now + fadeSec * 0.92);
        bed.bedEnv.gain.setValueAtTime(0, now + fadeSec);
      } catch {
        // Fall through to timer cleanup
      }
    }

    bed.stopTimer = setTimeout(() => {
      this._disposeBedNodes(bed);
    }, ms + 15);
  }

  /**
   * Number of live bed oscillator nodes (must be 0 in STANDBY and COMPLETE).
   */
  getActiveBedNodeCount() {
    let count = this._bed && this._bed.active ? 2 : 0;
    for (const b of this._fadingBeds) {
      if (b && b.active) count += 2;
    }
    return count;
  }

  getDebugState() {
    return {
      muted: this._muted,
      ducked: this._ducked,
      silenceDropped: this._silenceDropped,
      activeBedNodes: this.getActiveBedNodeCount(),
      activeVoiceId: this._activePlayback ? this._activePlayback.trackId : null,
      queuedVoices: this._voiceQueue.length,
      activeRafCount: this.getActiveRafCount(),
      ctxState: this._ctx ? this._ctx.state : 'uninitialized',
      manifestLoaded: this._manifestLoaded
    };
  }

  /* ========================================================================
     Non-Preemptive Voice Playback, Sequencer & Smooth Fade-Out (P0-5)
     ======================================================================== */

  _clearFadeTimers() {
    if (this._fadeOutTimer !== null) {
      clearTimeout(this._fadeOutTimer);
      this._fadeOutTimer = null;
    }
    if (this._fadeStepTimer !== null) {
      clearInterval(this._fadeStepTimer);
      this._fadeStepTimer = null;
    }
    if (this._fadeOutResolve) {
      const resolveFade = this._fadeOutResolve;
      this._fadeOutResolve = null;
      resolveFade();
    }
  }

  _clearSequenceGap() {
    if (this._sequenceGapTimer !== null) {
      clearTimeout(this._sequenceGapTimer);
      this._sequenceGapTimer = null;
    }
    if (this._sequenceGapResolve) {
      const fn = this._sequenceGapResolve;
      this._sequenceGapResolve = null;
      fn(false);
    }
  }

  _clearVoiceQueue() {
    if (this._voiceQueue.length === 0) return;
    const pending = this._voiceQueue.splice(0, this._voiceQueue.length);
    for (const item of pending) {
      const durationMs = this.getTrackDurationMs(item.trackId);
      item.resolve({ played: false, cancelled: true, durationMs });
    }
  }

  _finalizeActivePlayback(active, { played, interrupted = false, timedOut = false, error = false, blocked = false, fadedOut = false }) {
    if (this._activePlayback !== active) return;
    this._activePlayback = null;
    this._isFadingOutVoice = false;
    this._fadeOutPromise = null;
    this._clearFadeTimers();

    clearTimeout(active.guardTimer);
    active.el.onended = null;
    active.el.onerror = null;

    const rawCurrent = Number(active.el.currentTime);
    const rawDuration = Number.isFinite(active.el.duration) && active.el.duration > 0
      ? active.el.duration
      : (active.durationMs / 1000);
    const duration = round3(rawDuration);
    const endedAt = round1(performance.now());

    let currentTime;
    if (played && !interrupted && !timedOut && !error && !blocked) {
      currentTime = round3(Number.isFinite(rawCurrent) && rawCurrent > 0 ? rawCurrent : duration);
    } else {
      currentTime = round3(Number.isFinite(rawCurrent) ? Math.max(0, rawCurrent) : 0);
    }

    const completed = Boolean(played && !interrupted && !error && !blocked && currentTime >= duration - 0.05);
    const truncated = Boolean(interrupted || (played && !completed));

    if (interrupted || error || blocked || timedOut) {
      try {
        active.el.pause();
        active.el.currentTime = 0;
      } catch {
        // Ignore reset errors
      }
    }

    active.el.volume = this._muted ? 0 : this._voiceVolume;
    this._resetVoiceBusGain();
    this.duck(false);

    if (!blocked) {
      this._recordVoiceLog({
        id: active.trackId,
        startedAt: active.startedAt,
        endedAt,
        currentTime,
        duration,
        completed,
        truncated
      });
    }

    this._emitVoiceState(false, active.trackId);
    active.resolve({
      played,
      interrupted,
      fadedOut,
      timedOut,
      error,
      blocked,
      completed,
      truncated,
      currentTime,
      duration,
      durationMs: active.durationMs
    });
  }

  stopVoice() {
    this._sequenceToken += 1;
    this._activeCallerToken = null;
    this._clearSequenceGap();
    this._clearVoiceQueue();

    if (!this._activePlayback) {
      this._clearFadeTimers();
      this._isFadingOutVoice = false;
      this._fadeOutPromise = null;
      this._resetVoiceBusGain();
      this.duck(false);
      return;
    }

    const active = this._activePlayback;
    this._finalizeActivePlayback(active, { played: false, interrupted: true });
  }

  /**
   * Internal fade-out helper that does not alter _sequenceToken (used safely by playVoiceSequence).
   */
  _fadeOutActiveVoice(fadeMs = 150) {
    const ms = Math.max(0, Number(fadeMs) || 0);
    if (!this._activePlayback) {
      this._resetVoiceBusGain();
      this.duck(false);
      return Promise.resolve();
    }

    if (ms <= 0) {
      const active = this._activePlayback;
      this._finalizeActivePlayback(active, { played: false, interrupted: true });
      return Promise.resolve();
    }

    if (this._isFadingOutVoice && this._fadeOutPromise) {
      return this._fadeOutPromise;
    }

    const active = this._activePlayback;
    this._isFadingOutVoice = true;

    this._fadeOutPromise = new Promise((resolve) => {
      let settled = false;
      const settle = () => {
        if (settled) return false;
        settled = true;
        if (this._fadeOutResolve === resolveFade) {
          this._fadeOutResolve = null;
        }
        return true;
      };
      const resolveFade = () => {
        if (!settle()) return;
        resolve();
      };
      const done = () => {
        if (!settle()) return;
        this._clearFadeTimers();
        if (this._activePlayback === active) {
          this._finalizeActivePlayback(active, { played: false, interrupted: true, fadedOut: true });
        } else {
          this._isFadingOutVoice = false;
          this._fadeOutPromise = null;
          this._resetVoiceBusGain();
        }
        resolve();
      };
      this._fadeOutResolve = resolveFade;

      const routedThroughBus =
        this._ctx &&
        this._ctx.state === 'running' &&
        this._voiceBus &&
        this._connectedEls.has(active.el);

      if (routedThroughBus) {
        try {
          const now = this._ctx.currentTime;
          const fadeSec = ms / 1000;
          this._voiceBus.gain.cancelScheduledValues(now);
          const current = Math.max(0.0001, this._voiceBus.gain.value);
          this._voiceBus.gain.setValueAtTime(current, now);
          this._voiceBus.gain.linearRampToValueAtTime(0.0001, now + fadeSec * 0.92);
          this._voiceBus.gain.setValueAtTime(0, now + fadeSec);
        } catch {
          // Fall through to timer stop
        }
      } else {
        const startVol = Number.isFinite(active.el.volume) ? active.el.volume : this._voiceVolume;
        const startTs = performance.now();
        this._fadeStepTimer = setInterval(() => {
          if (this._activePlayback !== active) {
            clearInterval(this._fadeStepTimer);
            this._fadeStepTimer = null;
            return;
          }
          const frac = Math.min(1, (performance.now() - startTs) / ms);
          active.el.volume = Math.max(0, startVol * (1 - frac));
        }, 20);
      }

      this._fadeOutTimer = setTimeout(done, ms);
    });

    return this._fadeOutPromise;
  }

  /**
   * Smoothly fade out active voice over fadeMs (default 150ms) and cancel queued tracks.
   */
  fadeOutVoice(fadeMs = 150) {
    this._sequenceToken += 1;
    this._activeCallerToken = null;
    this._clearSequenceGap();
    this._clearVoiceQueue();
    return this._fadeOutActiveVoice(fadeMs);
  }

  cancelVoiceSequence(token) {
    if (token !== undefined && token !== null && token !== this._activeCallerToken) {
      return;
    }
    this._sequenceToken += 1;
    this._activeCallerToken = null;
    this._clearSequenceGap();
    this._clearVoiceQueue();
  }

  _drainVoiceQueue() {
    if (this._activePlayback || this._voiceQueue.length === 0) return;
    if (this._muted || !this._voiceEnabled) {
      this._clearVoiceQueue();
      return;
    }
    const next = this._voiceQueue.shift();
    if (!next) return;
    this._startVoiceTrack(next.trackId, next.options).then(next.resolve);
  }

  _startVoiceTrack(trackId, options = {}) {
    const track = this._tracks.get(trackId);
    const durationMs = track ? Number(track.duration_ms) || 1600 : 1600;

    if (!track || this._muted || !this._voiceEnabled) {
      return Promise.resolve({ played: false, skipped: true, durationMs });
    }

    let el = this._audioEls.get(trackId);
    if (!el && typeof Audio !== 'undefined') {
      el = new Audio(`./${track.file.replace(/^\.\//, '')}`);
      el.preload = 'auto';
      this._audioEls.set(trackId, el);
    }

    if (!el) {
      return Promise.resolve({ played: false, unsupported: true, durationMs });
    }

    this._resetVoiceBusGain();
    el.volume = this._voiceVolume;
    try {
      el.currentTime = 0;
    } catch {
      // Ignore if metadata not loaded yet
    }

    // Route through Web Audio analyser -> voiceBus -> masterGain whenever AudioContext is running
    this._connectVoiceElement(el);

    return new Promise((resolve) => {
      const startedAt = round1(performance.now());
      const active = {
        el,
        trackId,
        durationMs,
        startedAt,
        guardTimer: null,
        resolve: (res) => {
          resolve(res);
          queueMicrotask(() => this._drainVoiceQueue());
        }
      };

      active.guardTimer = setTimeout(() => {
        this._finalizeActivePlayback(active, { played: true, timedOut: true });
      }, durationMs + 2000);

      this._activePlayback = active;

      el.onended = () => {
        this._finalizeActivePlayback(active, { played: true });
      };
      el.onerror = () => {
        this._finalizeActivePlayback(active, { played: false, error: true });
      };

      this.duck(true);

      let playPromise;
      try {
        playPromise = el.play();
      } catch {
        this._finalizeActivePlayback(active, { played: false, blocked: true });
        return;
      }

      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (this._activePlayback === active) {
              this._emitVoiceState(true, trackId);
            }
          })
          .catch(() => {
            this._finalizeActivePlayback(active, { played: false, blocked: true });
          });
      } else {
        this._emitVoiceState(true, trackId);
      }
    });
  }

  /**
   * Non-preemptive voice trigger (P0-5): queues behind active playback by default
   * rather than truncating in-flight speech. Pass `{ replace: true }` only for hard alerts.
   */
  playVoice(trackId, options = {}) {
    const track = this._tracks.get(trackId);
    const durationMs = track ? Number(track.duration_ms) || 1600 : 1600;

    if (!track || this._muted || !this._voiceEnabled) {
      return Promise.resolve({ played: false, skipped: true, durationMs });
    }

    if (options.replace === true) {
      this.stopVoice();
      return this._startVoiceTrack(trackId, options);
    }

    if (this._activePlayback || this._isFadingOutVoice) {
      return new Promise((resolve) => {
        this._voiceQueue.push({ trackId, options, resolve });
      });
    }

    return this._startVoiceTrack(trackId, options);
  }

  _sleepSequenceGap(gapMs, seqToken) {
    if (gapMs <= 0) {
      return Promise.resolve(seqToken === this._sequenceToken);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        this._sequenceGapTimer = null;
        this._sequenceGapResolve = null;
        resolve(ok && seqToken === this._sequenceToken);
      };
      this._sequenceGapResolve = done;
      this._sequenceGapTimer = setTimeout(() => done(true), gapMs);
    });
  }

  /**
   * Event-driven serial voice queue (P0-5): plays each track sequentially on `ended`,
   * inserting `gapMs` silence between tracks, cancellable via fadeOutVoice or new token.
   */
  async playVoiceSequence(ids = [], { gapMs = 150, token = null } = {}) {
    this._sequenceToken += 1;
    const seqToken = this._sequenceToken;
    this._activeCallerToken = token;
    this._clearSequenceGap();
    this._clearVoiceQueue();

    if (this._activePlayback) {
      await this._fadeOutActiveVoice(80);
      if (seqToken !== this._sequenceToken) {
        return { played: false, cancelled: true, completedCount: 0, total: ids.length };
      }
    }

    if (!Array.isArray(ids) || ids.length === 0 || this._muted || !this._voiceEnabled) {
      return { played: false, skipped: true, completedCount: 0, total: Array.isArray(ids) ? ids.length : 0 };
    }

    const gap = Math.max(0, Number(gapMs) || 0);
    let completedCount = 0;

    for (let i = 0; i < ids.length; i += 1) {
      if (seqToken !== this._sequenceToken || this._muted || !this._voiceEnabled) {
        return { played: completedCount > 0, cancelled: true, completedCount, total: ids.length };
      }

      const res = await this._startVoiceTrack(ids[i]);
      if (res && res.completed) {
        completedCount += 1;
      }

      if (seqToken !== this._sequenceToken || this._muted || !this._voiceEnabled) {
        return { played: completedCount > 0, cancelled: true, completedCount, total: ids.length };
      }

      if (i < ids.length - 1 && gap > 0) {
        const okGap = await this._sleepSequenceGap(gap, seqToken);
        if (!okGap) {
          return { played: completedCount > 0, cancelled: true, completedCount, total: ids.length };
        }
      }
    }

    return { played: true, cancelled: false, completedCount, total: ids.length };
  }

  /* ========================================================================
     Live Analyser EQ Bars (strictly Stage 3B only, 0 rAF otherwise)
     ======================================================================== */

  startVoiceEq(eqEl) {
    this._eqEl = eqEl || this._eqEl;
    if (!this._eqEl || this._muted || !this._voiceEnabled) return;
    this._eqActive = true;

    const ctx = this._ensureContext(true);
    if (!ctx || ctx.state !== 'running') return;

    if (this._activePlayback?.el) {
      this._connectVoiceElement(this._activePlayback.el);
    }

    if (this._eqRafId !== null) return;
    const bars = Array.from(this._eqEl.children);
    const tick = () => {
      if (!this._eqActive || this._muted) {
        this._eqRafId = null;
        return;
      }
      if (this._analyser && this._freqData && this._activePlayback) {
        this._analyser.getByteFrequencyData(this._freqData);
        for (let i = 0; i < bars.length; i += 1) {
          const bin = Math.min(this._freqData.length - 1, 1 + i * 2);
          const energy = this._freqData[bin] / 255;
          const h = Math.round(3 + energy * 11);
          bars[i].style.height = `${h}px`;
        }
      } else {
        for (let i = 0; i < bars.length; i += 1) {
          bars[i].style.height = STATIC_EQ_HEIGHTS[i % STATIC_EQ_HEIGHTS.length];
        }
      }
      this._eqRafId = requestRaf(tick);
    };

    this._eqRafId = requestRaf(tick);
  }

  stopVoiceEq() {
    this._eqActive = false;
    if (this._eqRafId !== null) {
      cancelRaf(this._eqRafId);
      this._eqRafId = null;
    }
    if (this._eqEl) {
      const bars = Array.from(this._eqEl.children);
      for (let i = 0; i < bars.length; i += 1) {
        bars[i].style.height = STATIC_EQ_HEIGHTS[i % STATIC_EQ_HEIGHTS.length];
      }
    }
  }

  getActiveRafCount() {
    return this._eqRafId !== null ? 1 : 0;
  }

  /* ========================================================================
     Layered Web Audio API Procedural Foley Synthesizer (routed to foleyBus)
     ======================================================================== */

  _panDest(ctx, pan = 0) {
    const dest = this._getFoleyDest(ctx);
    if (typeof ctx.createStereoPanner === 'function' && pan !== 0) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      panner.connect(dest);
      return panner;
    }
    return dest;
  }

  /**
   * Dual-layer 55Hz sine + 110Hz lowpass sawtooth boot hum (700ms fade in/out).
   */
  playBootHum() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;
    const vol = 0.065 * this._sfxVolume;

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(55, now);
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(vol, now + 0.16);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.72);
    sub.connect(subGain).connect(dest);
    sub.start(now);
    sub.stop(now + 0.75);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + 0.45);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol * 0.65, now + 0.16);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.72);
    osc.connect(filter).connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.75);
  }

  /**
   * Crisp 1800Hz mechanical keyboard micro-contact.
   */
  playKeyTick() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1800, now);
    osc.frequency.exponentialRampToValueAtTime(720, now + 0.016);

    const vol = 0.042 * this._sfxVolume;
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.021);

    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.024);
  }

  /**
   * 380ms bandpass laser sweep (900Hz -> 2100Hz, Q=4.5).
   */
  playScanLaserSweep() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const len = Math.floor(ctx.sampleRate * 0.38);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      ch[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 4.5;
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(2100, now + 0.36);

    const sweepGain = ctx.createGain();
    const sVol = 0.065 * this._sfxVolume;
    sweepGain.gain.setValueAtTime(0.0001, now);
    sweepGain.gain.linearRampToValueAtTime(sVol, now + 0.06);
    sweepGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

    noise.connect(filter).connect(sweepGain).connect(this._panDest(ctx, 0.28));
    noise.start(now);
    noise.stop(now + 0.39);
  }

  /**
   * Relay mechanical detent click - 40ms square wave sweep with highpass.
   */
  playRelayClick() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(3000, now);
    osc.frequency.exponentialRampToValueAtTime(1800, now + 0.04);

    filter.type = 'highpass';
    filter.frequency.setValueAtTime(2000, now);

    const vol = 0.08 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);

    osc.connect(filter).connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  /**
   * Servo motor sweep - 80ms sawtooth sweep 600->2400Hz with lowpass.
   */
  playServoSweep() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(600, now);
    osc.frequency.linearRampToValueAtTime(2400, now + 0.08);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.linearRampToValueAtTime(3200, now + 0.08);

    const vol = 0.12 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);

    osc.connect(filter).connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.085);
  }

  /**
   * Optical release click - 60ms broadband noise burst.
   */
  playOpticalRelease() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;

    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      ch[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(3000, now);
    filter.frequency.exponentialRampToValueAtTime(1000, now + 0.06);
    filter.Q.value = 1.0;

    const gain = ctx.createGain();
    const vol = 0.1 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

    noise.connect(filter).connect(gain).connect(dest);
    noise.start(now);
    noise.stop(now + 0.065);
  }

  /**
   * Sub bass pressure lock - 400ms 60Hz sine with pulse envelope.
   */
  playSubPressureLock() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(60, now);

    const vol = 0.14 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);

    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.42);
  }

  /**
   * Ultra-light -24dB right-panned (+0.35) narrow-bandpass data grain synced to Hex matrix ticks.
   */
  playHexGrain() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    const f = 1800 + Math.random() * 1800;
    osc.type = 'square';
    osc.frequency.setValueAtTime(f * 0.5, now);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(f, now);
    filter.Q.value = 6.0;

    const vol = 0.032 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);

    osc.connect(filter).connect(gain).connect(this._panDest(ctx, 0.35));
    osc.start(now);
    osc.stop(now + 0.026);
  }

  /**
   * Dual-channel bandpass descending pulse (340Hz -> 120Hz) + 60ms filtered white noise cutoff.
   */
  playErrorAlert() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;

    [
      { offset: 0, pan: -0.25 },
      { offset: 0.115, pan: 0.25 }
    ].forEach(({ offset, pan }) => {
      const start = now + offset;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340, start);
      osc.frequency.exponentialRampToValueAtTime(120, start + 0.11);

      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(340, start);
      filter.frequency.exponentialRampToValueAtTime(150, start + 0.11);
      filter.Q.value = 2.2;

      const vol = 0.11 * this._sfxVolume;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(vol, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.13);

      osc.connect(filter).connect(gain).connect(this._panDest(ctx, pan));
      osc.start(start);
      osc.stop(start + 0.14);
    });

    const len = Math.floor(ctx.sampleRate * 0.06);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(640, now);
    bp.Q.value = 1.8;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.06 * this._sfxVolume, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    noise.connect(bp).connect(ng).connect(dest);
    noise.start(now);
    noise.stop(now + 0.065);
  }

  /**
   * Broadband bandpass white-noise transition sweep (500Hz -> 2600Hz, aligned to exit durationMs).
   */
  playDissolveSweep(durationMs = 800) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const dest = this._getFoleyDest(ctx);
    const now = ctx.currentTime;
    const durSec = Math.max(0.16, Math.min(0.85, durationMs / 1000));
    const sampleCount = Math.floor(ctx.sampleRate * durSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      const env = Math.sin((i / sampleCount) * Math.PI);
      channel[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(500, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + durSec * 0.92);
    filter.Q.value = 1.6;

    const gain = ctx.createGain();
    const vol = 0.075 * this._sfxVolume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    src.connect(filter).connect(gain).connect(dest);
    src.start(now);
    src.stop(now + durSec + 0.02);
  }
}

export const audioEngine = new AudioEngine();
