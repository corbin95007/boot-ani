/**
 * Native Host Bridge (WebKitGTK6 / greetd vs. Browser Preview Mock Mode).
 * Auto-detects `window.webkit?.messageHandlers?.greeter` and exposes clean async APIs.
 */

const AUTH_TIMEOUT_MS = 15000;
const SESSION_START_TIMEOUT_MS = 8000;
const DISPLAY_DATA_TIMEOUT_MS = 1500;
const DEFAULT_AVATAR_PATH = '';

function pickNonEmptyString(val, fallback) {
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

function normalizeBadges(badges) {
  if (!Array.isArray(badges)) return [];
  return badges
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildBaseDisplayData(cfg = {}, { previewSample = false } = {}) {
  const op = cfg?.operator && typeof cfg.operator === 'object' ? cfg.operator : {};
  const cfgBadges = normalizeBadges(cfg?.systemBadges);
  const avatar = pickNonEmptyString(cfg?.avatarPath, '') ||
    pickNonEmptyString(cfg?.avatar?.src, '') ||
    DEFAULT_AVATAR_PATH;

  return {
    userName: pickNonEmptyString(op.name, 'OPERATOR'),
    operatorId: pickNonEmptyString(op.id, 'OP-01'),
    operatorRole: pickNonEmptyString(op.role, 'OPERATOR'),
    avatar,
    osName: 'Ubuntu',
    osVersion: previewSample ? '26.04 LTS' : '',
    desktopEnv: 'WAYLAND',
    hardware: {
      cpu: previewSample ? 'PREVIEW CPU' : '',
      ram: previewSample ? '32 GB' : '',
      gpu: previewSample ? 'Graphics Card' : '',
      badges: cfgBadges.length > 0
        ? cfgBadges
        : (previewSample ? ['KRN 7.0', 'DRM/KMS', 'Graphics Card', 'PAM', 'WAYLAND'] : [])
    },
    sessionName: pickNonEmptyString(cfg?.session, 'ubuntu'),
    host: pickNonEmptyString(op.host, 'LOCALHOST')
  };
}

function mergeDisplayData(base, patch) {
  if (!patch || typeof patch !== 'object') return base;
  const rawHw = patch.hardware && typeof patch.hardware === 'object' ? patch.hardware : {};
  const patchBadges = Array.isArray(rawHw.badges) ? normalizeBadges(rawHw.badges) : null;
  const baseSys = base.system && typeof base.system === 'object' ? base.system : null;
  const patchSys = patch.system && typeof patch.system === 'object' ? patch.system : null;
  const baseBat = baseSys?.battery && typeof baseSys.battery === 'object' ? baseSys.battery : null;
  const patchBat = patchSys?.battery && typeof patchSys.battery === 'object' ? patchSys.battery : null;
  const baseOp = base.operator && typeof base.operator === 'object' ? base.operator : null;
  const patchOp = patch.operator && typeof patch.operator === 'object' ? patch.operator : null;

  const merged = {
    ...base,
    ...patch,
    userName: pickNonEmptyString(patch.userName, base.userName),
    operatorId: pickNonEmptyString(patch.operatorId, base.operatorId),
    operatorRole: pickNonEmptyString(patch.operatorRole, base.operatorRole),
    avatar: typeof patch.avatar === 'string' ? patch.avatar.trim() : base.avatar,
    osName: pickNonEmptyString(patch.osName, base.osName),
    osVersion: typeof patch.osVersion === 'string' ? patch.osVersion.trim() : base.osVersion,
    desktopEnv: pickNonEmptyString(patch.desktopEnv, base.desktopEnv),
    hardware: {
      cpu: typeof rawHw.cpu === 'string' ? rawHw.cpu.trim() : base.hardware.cpu,
      ram: typeof rawHw.ram === 'string' ? rawHw.ram.trim() : base.hardware.ram,
      gpu: typeof rawHw.gpu === 'string' ? rawHw.gpu.trim() : base.hardware.gpu,
      badges: patchBadges !== null ? patchBadges : [...base.hardware.badges]
    },
    sessionName: pickNonEmptyString(patch.sessionName, base.sessionName),
    host: pickNonEmptyString(patch.host, base.host)
  };
  if (baseSys || patchSys) {
    merged.system = {
      ...(baseSys || {}),
      ...(patchSys || {}),
      ...((baseBat || patchBat) ? { battery: { ...(baseBat || {}), ...(patchBat || {}) } } : {})
    };
  }
  if (baseOp || patchOp) {
    merged.operator = { ...(baseOp || {}), ...(patchOp || {}) };
  }
  delete merged.type;
  delete merged.data;
  return merged;
}

class GreeterBridge {
  constructor() {
    this._hasWebKit = typeof window !== 'undefined' &&
      typeof window.webkit?.messageHandlers?.greeter?.postMessage === 'function';
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const params = new URLSearchParams(search);
    this._forceProduction = params.get('production') === '1';
    this._pendingAuth = null;
    this._pendingSession = null;
    this._pendingDisplayData = null;
    this._listeners = new Set();

    // Register global native-to-JS receiver for WebKitGTK6 host injections
    if (typeof window !== 'undefined') {
      window.__GREETER_BRIDGE_RECEIVE__ = (msg) => {
        this._handleIncoming(msg);
      };
    }
  }

  /**
   * True when running inside native WebKitGTK6 host.
   */
  isWebKitHost() {
    return this._hasWebKit;
  }

  /**
   * True when running in native host or with `?production=1` (hides preview-only UI).
   */
  isProductionHost() {
    return this._hasWebKit || this._forceProduction;
  }

  /**
   * True only when running in non-production browser preview mode.
   */
  isPreviewMode() {
    return !this.isProductionHost();
  }

  /**
   * Subscribe to host-pushed telemetry or config messages.
   */
  onHostMessage(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _post(payload) {
    if (!this._hasWebKit) return false;
    try {
      window.webkit.messageHandlers.greeter.postMessage(payload);
      return true;
    } catch {
      return false;
    }
  }

  _handleIncoming(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'auth_result' && this._pendingAuth) {
      const pending = this._pendingAuth;
      this._pendingAuth = null;
      clearTimeout(pending.timer);
      pending.resolve({
        ok: Boolean(msg.ok),
        message: typeof msg.message === 'string' ? msg.message : (msg.ok ? 'ACCESS GRANTED' : 'INVALID CREDENTIALS')
      });
    }
    if ((msg.type === 'display-data' || msg.type === 'display_data') && this._pendingDisplayData) {
      const pending = this._pendingDisplayData;
      this._pendingDisplayData = null;
      clearTimeout(pending.timer);
      const payload = msg.data && typeof msg.data === 'object' ? msg.data : msg;
      pending.resolve(payload);
    }
    if ((msg.type === 'session-started' || msg.type === 'session_started') && this._pendingSession) {
      const pending = this._pendingSession;
      this._pendingSession = null;
      clearTimeout(pending.timer);
      pending.resolve({
        ok: true,
        session: pickNonEmptyString(msg.session, pending.session)
      });
    }
    if ((msg.type === 'session-error' || msg.type === 'session_error') && this._pendingSession) {
      const pending = this._pendingSession;
      this._pendingSession = null;
      clearTimeout(pending.timer);
      pending.reject(new Error(pickNonEmptyString(msg.message, 'SESSION_ERROR')));
    }
    for (const listener of this._listeners) {
      try {
        listener(msg);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  /**
   * Notify host that greeter DOM & assets are initialized.
   */
  notifyReady() {
    this._post({ type: 'ready', ts: Date.now() });
  }

  /**
   * Request display metadata once during BOOT.
   * - Native host: requests `get-display-data` and falls back to cfg defaults on timeout/disconnect.
   * - Preview mode: merges cfg-backed sample data with `window.__GREETER_PREVIEW_DATA__` if present.
   */
  getDisplayData(cfg = {}) {
    if (this._hasWebKit) {
      const fallback = buildBaseDisplayData(cfg, { previewSample: false });
      if (this._pendingDisplayData) {
        clearTimeout(this._pendingDisplayData.timer);
        this._pendingDisplayData.resolve(null);
        this._pendingDisplayData = null;
      }

      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this._pendingDisplayData) {
            this._pendingDisplayData = null;
            console.warn('[bridge] get-display-data timed out, falling back to cfg defaults');
            resolve(fallback);
          }
        }, DISPLAY_DATA_TIMEOUT_MS);

        this._pendingDisplayData = {
          timer,
          resolve: (payload) => resolve(mergeDisplayData(fallback, payload))
        };

        const sent = this._post({ type: 'get-display-data' });
        if (!sent) {
          clearTimeout(timer);
          this._pendingDisplayData = null;
          console.warn('[bridge] get-display-data host disconnected, falling back to cfg defaults');
          resolve(fallback);
        }
      });
    }

    if (this.isPreviewMode()) {
      const base = buildBaseDisplayData(cfg, { previewSample: true });
      const override = typeof window !== 'undefined' &&
        window.__GREETER_PREVIEW_DATA__ &&
        typeof window.__GREETER_PREVIEW_DATA__ === 'object'
        ? window.__GREETER_PREVIEW_DATA__
        : null;
      return Promise.resolve(mergeDisplayData(base, override));
    }

    return Promise.resolve(buildBaseDisplayData(cfg, { previewSample: false }));
  }

  /**
   * Authenticate operator credentials.
   * Mock verification ('wrong' / 'fail' rejected, non-empty accepted) exists strictly inside `isPreviewMode()`.
   */
  authenticate(username, password) {
    if (this._hasWebKit) {
      if (this._pendingAuth) {
        clearTimeout(this._pendingAuth.timer);
        this._pendingAuth.resolve({ ok: false, message: 'AUTH SUPERSEDED' });
        this._pendingAuth = null;
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this._pendingAuth) {
            this._pendingAuth = null;
            resolve({ ok: false, message: 'AUTH TIMEOUT' });
          }
        }, AUTH_TIMEOUT_MS);

        this._pendingAuth = { resolve, timer };
        const sent = this._post({
          type: 'authenticate',
          username: String(username || ''),
          password: String(password || '')
        });
        if (!sent) {
          clearTimeout(timer);
          this._pendingAuth = null;
          resolve({ ok: false, message: 'HOST DISCONNECTED' });
        }
      });
    }

    if (this.isPreviewMode()) {
      // Preview-only mock verification (never active in production host mode)
      return new Promise((resolve) => {
        const normalized = String(password || '').trim().toLowerCase();
        setTimeout(() => {
          if (!normalized) {
            resolve({ ok: false, message: 'CREDENTIALS REQUIRED' });
            return;
          }
          if (normalized === 'wrong' || normalized === 'fail') {
            resolve({ ok: false, message: 'INVALID CREDENTIALS' });
            return;
          }
          resolve({ ok: true, message: 'ACCESS GRANTED' });
        }, 75);
      });
    }

    return Promise.resolve({ ok: false, message: 'HOST BRIDGE UNAVAILABLE' });
  }

  /**
   * Request desktop session handoff after dissolve exit completes.
   * Waits for host confirmation (`session-started` / `session-error`) or times out.
   */
  startSession(name = 'ubuntu', opts = {}) {
    const sessionName = pickNonEmptyString(name, 'ubuntu');
    const rawTimeout = opts?.timeoutMs;
    const timeoutMs = Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) > 0
      ? Number(rawTimeout)
      : SESSION_START_TIMEOUT_MS;

    if (this._hasWebKit) {
      if (this._pendingSession) {
        clearTimeout(this._pendingSession.timer);
        this._pendingSession.reject(new Error('SESSION_SUPERSEDED'));
        this._pendingSession = null;
      }

      return new Promise((resolve, reject) => {
        const pending = { session: sessionName, resolve, reject, timer: null };
        pending.timer = setTimeout(() => {
          if (this._pendingSession === pending) {
            this._pendingSession = null;
            reject(new Error('SESSION_START_TIMEOUT'));
          }
        }, timeoutMs);

        this._pendingSession = pending;
        const sent = this._post({ type: 'start-session', session: sessionName });
        if (!sent) {
          clearTimeout(pending.timer);
          if (this._pendingSession === pending) {
            this._pendingSession = null;
          }
          reject(new Error('HOST_DISCONNECTED'));
        }
      });
    }

    if (this.isPreviewMode()) {
      const mock = typeof window !== 'undefined' ? window.__GREETER_MOCK_SESSION_RESULT__ : undefined;

      if (mock === undefined || mock === null) {
        return Promise.resolve().then(() => ({ ok: true, session: sessionName }));
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        let actionTimer = null;
        const timeoutTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          clearTimeout(actionTimer);
          reject(new Error('SESSION_START_TIMEOUT'));
        }, timeoutMs);

        const settle = (fn) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          clearTimeout(actionTimer);
          fn();
        };

        if (mock === 'timeout' || (typeof mock === 'object' && mock.timeout === true)) {
          return;
        }

        const isObject = typeof mock === 'object';
        const delayMs = isObject && Number.isFinite(Number(mock.delayMs))
          ? Math.max(0, Number(mock.delayMs))
          : 0;
        const shouldFail = mock === 'error' || (isObject && mock.ok === false);
        const message = isObject
          ? pickNonEmptyString(mock.message, 'MOCK_SESSION_ERROR')
          : 'MOCK_SESSION_ERROR';
        const resolvedSession = isObject
          ? pickNonEmptyString(mock.session, sessionName)
          : sessionName;

        const runResult = () => {
          if (shouldFail) {
            settle(() => reject(new Error(message)));
          } else {
            settle(() => resolve({ ok: true, session: resolvedSession }));
          }
        };

        if (delayMs > 0) {
          actionTimer = setTimeout(runResult, delayMs);
        } else {
          queueMicrotask(runResult);
        }
      });
    }

    return Promise.reject(new Error('HOST_BRIDGE_UNAVAILABLE'));
  }

  /**
   * Request ACPI system power action ('reboot' | 'shutdown').
   */
  power(action) {
    if (action !== 'reboot' && action !== 'shutdown') return false;
    if (this._hasWebKit) {
      return this._post({ type: 'power', action });
    }
    return true;
  }
}

export const bridge = new GreeterBridge();
