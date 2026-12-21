/**
 * Read-only Display Data Layer (§5.3 + P0-2 + P2-7):
 * - Fetches display metadata once during BOOT via `bridge.getDisplayData(cfg)`.
 * - Normalizes and deeply freezes the snapshot so runtime stages perform zero extra I/O
 *   and consumers cannot mutate shared display state.
 * - Priority: native bridge `get-display-data` payload > `cfg.system`/`cfg.operator` > `DEFAULT_CONFIG`.
 */

import { bridge } from './bridge.js';
import { DEFAULT_CONFIG } from './config.js';

let cachedDisplayData = null;
let pendingInit = null;

function cleanStr(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function cleanUid(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return String(Math.floor(value));
  }
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return String(fallback);
}

function cleanNonNegInt(value, fallback) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    return fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function cleanPercent(value, fallback) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    return fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n))) : fallback;
}

function cleanBadges(list) {
  if (!Array.isArray(list)) return null;
  return list
    .filter((b) => typeof b === 'string')
    .map((b) => b.trim())
    .filter(Boolean);
}

function normalizeAndFreeze(raw = {}, cfg = DEFAULT_CONFIG) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const defOp = DEFAULT_CONFIG.operator;
  const defSys = DEFAULT_CONFIG.system;
  const defBat = defSys.battery;

  const op = cfg?.operator && typeof cfg.operator === 'object' ? cfg.operator : defOp;
  const cfgSys = cfg?.system && typeof cfg.system === 'object' ? cfg.system : defSys;
  const cfgBat = cfgSys.battery && typeof cfgSys.battery === 'object' ? cfgSys.battery : defBat;

  const rawHw = safe.hardware && typeof safe.hardware === 'object' ? safe.hardware : {};
  const rawSys = safe.system && typeof safe.system === 'object' ? safe.system : {};
  const rawBat = rawSys.battery && typeof rawSys.battery === 'object' ? rawSys.battery : {};

  const cfgBadges = cleanBadges(cfg?.systemBadges);
  const fallbackBadges = cfgBadges && cfgBadges.length > 0 ? cfgBadges : [...DEFAULT_CONFIG.systemBadges];
  const hwBadges = cleanBadges(rawHw.badges);
  const badges = hwBadges !== null ? hwBadges : fallbackBadges;

  const userName = cleanStr(safe.userName, cleanStr(op.name, defOp.name));
  const loginName = cleanStr(
    safe.loginName,
    cleanStr(op.loginName, userName.toLowerCase() || defOp.loginName)
  );
  const uid = cleanUid(safe.uid, cleanUid(op.uid, defOp.uid));
  const home = cleanStr(safe.home, cleanStr(op.home, `/home/${loginName}`));

  const cpu = cleanStr(rawHw.cpu, cleanStr(rawSys.cpu, cleanStr(cfgSys.cpu, defSys.cpu)));
  const ram = cleanStr(rawHw.ram, cleanStr(rawSys.ram, cleanStr(cfgSys.ram, defSys.ram)));
  const gpu = cleanStr(rawHw.gpu, cleanStr(rawSys.gpu, cleanStr(cfgSys.gpu, defSys.gpu)));

  const hardware = Object.freeze({
    cpu,
    ram,
    gpu,
    badges: Object.freeze(badges)
  });

  const battery = Object.freeze({
    present: typeof rawBat.present === 'boolean'
      ? rawBat.present
      : (typeof cfgBat.present === 'boolean' ? cfgBat.present : defBat.present),
    device: cleanStr(rawBat.device, cleanStr(cfgBat.device, defBat.device)),
    badge: cleanStr(rawBat.badge, cleanStr(cfgBat.badge, defBat.badge)),
    percent: cleanPercent(rawBat.percent, cleanPercent(cfgBat.percent, defBat.percent)),
    remaining: cleanStr(rawBat.remaining, cleanStr(cfgBat.remaining, defBat.remaining)),
    powerDetail: cleanStr(rawBat.powerDetail, cleanStr(cfgBat.powerDetail, defBat.powerDetail)),
    profile: cleanStr(rawBat.profile, cleanStr(cfgBat.profile, defBat.profile)),
    temp: cleanStr(rawBat.temp, cleanStr(cfgBat.temp, defBat.temp))
  });

  const system = Object.freeze({
    resolution: cleanStr(rawSys.resolution, cleanStr(cfgSys.resolution, defSys.resolution)),
    drmMode: cleanStr(rawSys.drmMode, cleanStr(cfgSys.drmMode, defSys.drmMode)),
    arch: cleanStr(rawSys.arch, cleanStr(cfgSys.arch, defSys.arch)),
    kernel: cleanStr(rawSys.kernel, cleanStr(cfgSys.kernel, defSys.kernel)),
    initSystem: cleanStr(rawSys.initSystem, cleanStr(cfgSys.initSystem, defSys.initSystem)),
    pkgManager: cleanStr(rawSys.pkgManager, cleanStr(cfgSys.pkgManager, defSys.pkgManager)),
    filesystem: cleanStr(rawSys.filesystem, cleanStr(cfgSys.filesystem, defSys.filesystem)),
    networkShort: cleanStr(rawSys.networkShort, cleanStr(cfgSys.networkShort, defSys.networkShort)),
    networkSummary: cleanStr(rawSys.networkSummary, cleanStr(cfgSys.networkSummary, defSys.networkSummary)),
    securityTag: cleanStr(rawSys.securityTag, cleanStr(cfgSys.securityTag, defSys.securityTag)),
    uefiStatus: cleanStr(rawSys.uefiStatus, cleanStr(cfgSys.uefiStatus, defSys.uefiStatus)),
    tpmStatus: cleanStr(rawSys.tpmStatus, cleanStr(cfgSys.tpmStatus, defSys.tpmStatus)),
    audioStack: cleanStr(rawSys.audioStack, cleanStr(cfgSys.audioStack, defSys.audioStack)),
    uptimeSeconds: cleanNonNegInt(rawSys.uptimeSeconds, cleanNonNegInt(cfgSys.uptimeSeconds, defSys.uptimeSeconds)),
    battery
  });

  return Object.freeze({
    userName,
    loginName,
    uid,
    home,
    operatorId: cleanStr(safe.operatorId, cleanStr(op.id, defOp.id)),
    operatorRole: cleanStr(safe.operatorRole, cleanStr(op.role, defOp.role)),
    host: cleanStr(safe.host, cleanStr(op.host, defOp.host)),
    shell: cleanStr(safe.shell, cleanStr(op.shell, defOp.shell)),
    group: cleanStr(safe.group, cleanStr(op.group, defOp.group)),
    realm: cleanStr(safe.realm, cleanStr(op.realm, defOp.realm)),
    lastLogin: cleanStr(safe.lastLogin, cleanStr(op.lastLogin, defOp.lastLogin)),
    avatar: cleanStr(safe.avatar, cleanStr(cfg?.avatarPath, cleanStr(cfg?.avatar?.src, DEFAULT_CONFIG.avatarPath))),
    osName: cleanStr(safe.osName, cleanStr(cfgSys.osName, defSys.osName)),
    osVersion: cleanStr(safe.osVersion, cleanStr(cfgSys.osVersion, defSys.osVersion)),
    osCodename: cleanStr(safe.osCodename, cleanStr(cfgSys.osCodename, defSys.osCodename)),
    desktopEnv: cleanStr(safe.desktopEnv, cleanStr(cfgSys.desktopEnv, defSys.desktopEnv)),
    displayServer: cleanStr(safe.displayServer, cleanStr(cfgSys.displayServer, defSys.displayServer)),
    sessionName: cleanStr(safe.sessionName, cleanStr(cfg?.session, DEFAULT_CONFIG.session)),
    hardware,
    system
  });
}

function getPreviewSource(raw, cfg) {
  const override = typeof window !== 'undefined' &&
    window.__GREETER_PREVIEW_DATA__ &&
    typeof window.__GREETER_PREVIEW_DATA__ === 'object'
    ? window.__GREETER_PREVIEW_DATA__
    : null;

  if (!override) {
    // In preview mode, bridge.js fills static sample values (osVersion/desktopEnv/osName/hardware.cpu/ram/gpu)
    // when __GREETER_PREVIEW_DATA__ is absent; prefer cfg.system when explicitly configured.
    const cfgSys = cfg?.system || {};
    const safeRaw = raw && typeof raw === 'object' ? raw : {};
    const rawHw = safeRaw.hardware && typeof safeRaw.hardware === 'object' ? safeRaw.hardware : {};
    return {
      ...safeRaw,
      osName: cleanStr(cfgSys.osName, safeRaw.osName),
      osVersion: cleanStr(cfgSys.osVersion, safeRaw.osVersion),
      desktopEnv: cleanStr(cfgSys.desktopEnv, safeRaw.desktopEnv),
      hardware: {
        ...rawHw,
        cpu: cleanStr(cfgSys.cpu, rawHw.cpu),
        ram: cleanStr(cfgSys.ram, rawHw.ram),
        gpu: cleanStr(cfgSys.gpu, rawHw.gpu)
      }
    };
  }

  return override;
}

/**
 * Initialize and freeze display data once during BOOT.
 */
export async function initDisplayData(cfg = DEFAULT_CONFIG, { force = false } = {}) {
  if (cachedDisplayData && !force) {
    return cachedDisplayData;
  }
  if (pendingInit && !force) {
    return pendingInit;
  }

  pendingInit = (async () => {
    const raw = await bridge.getDisplayData(cfg);
    const effectiveRaw = bridge?.isWebKitHost?.() ? raw : getPreviewSource(raw, cfg);
    cachedDisplayData = normalizeAndFreeze(effectiveRaw, cfg);
    return cachedDisplayData;
  })();

  try {
    return await pendingInit;
  } finally {
    pendingInit = null;
  }
}

/**
 * Read-only accessor for cached display data (zero I/O).
 */
export function getDisplayData() {
  if (!cachedDisplayData) {
    return normalizeAndFreeze({}, DEFAULT_CONFIG);
  }
  return cachedDisplayData;
}

/**
 * Apply an asynchronous host-pushed delta (e.g. `system_info` message) and re-freeze.
 */
export function patchDisplayData(patch = {}, cfg = DEFAULT_CONFIG) {
  if (!patch || typeof patch !== 'object') return getDisplayData();
  const prev = getDisplayData();
  const patchSys = patch.system && typeof patch.system === 'object' ? patch.system : {};
  const patchBat = patchSys.battery && typeof patchSys.battery === 'object' ? patchSys.battery : {};
  const merged = {
    ...prev,
    ...patch,
    hardware: {
      ...prev.hardware,
      ...(patch.hardware && typeof patch.hardware === 'object' ? patch.hardware : {}),
      badges: Array.isArray(patch.hardware?.badges)
        ? patch.hardware.badges
        : [...prev.hardware.badges]
    },
    system: {
      ...prev.system,
      ...patchSys,
      battery: {
        ...prev.system.battery,
        ...patchBat
      }
    }
  };
  cachedDisplayData = normalizeAndFreeze(merged, cfg);
  return cachedDisplayData;
}
