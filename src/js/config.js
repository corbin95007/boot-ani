/**
 * Configuration loader, validator, defaults merger, and live theme/filter applicator.
 * Zero external dependencies; works in both browser preview and WebKitGTK6.
 */

export const VALID_THEMES = new Set(['dark', 'light']);
export const VALID_FILTERS = new Set([
  'duotone-cyan',
  'amber-terminal',
  'mono-blueprint',
  'clean-hud'
]);
export const VALID_PACINGS = new Set(['full', 'fast']);
export const VALID_EXITS = new Set(['mosaic', 'shutter', 'fade']);

export const DEFAULT_CONFIG = Object.freeze({
  introEnabled: true,
  allowSkip: false,
  theme: 'dark',
  avatarPath: '',
  session: 'ubuntu',
  sessionTimeoutMs: 8000,
  fast: false,
  accentColor: '#E95420',
  operator: Object.freeze({
    name: 'User',
    loginName: 'user',
    uid: 1000,
    home: '/home/user',
    id: 'OP-01',
    role: 'ROOT // OPERATOR',
    host: 'UBUNTU-26.04',
    shell: 'bash 5.2',
    group: 'sudo',
    realm: 'pam_unix',
    lastLogin: '12.16 09:14'
  }),
  system: Object.freeze({
    osName: 'Ubuntu',
    osVersion: '26.04 LTS',
    osCodename: 'Resolute Raccoon',
    desktopEnv: 'GNOME 50',
    displayServer: 'Wayland',
    resolution: '3840 × 2160',
    drmMode: 'drm / kms',
    arch: 'x86_64',
    kernel: 'Linux 7.0.0',
    initSystem: 'systemd 259',
    pkgManager: 'apt · dpkg',
    filesystem: 'ext4',
    networkShort: 'wlo1 · 5 GHz',
    networkSummary: 'Wi-Fi · 5 GHz',
    securityTag: 'AppArmor // LSM',
    uefiStatus: 'UEFI Secure Boot',
    tpmStatus: 'TPM 2.0 · PCR sealed',
    audioStack: 'PipeWire · ALSA',
    uptimeSeconds: 702,
    cpu: '',
    gpu: '',
    ram: '',
    battery: Object.freeze({
      present: true,
      device: 'BAT0',
      badge: 'AC online',
      percent: 92,
      remaining: 'AC direct',
      powerDetail: '48.2 Wh · 11.4 V',
      profile: 'balanced',
      temp: '34.2°C'
    })
  }),
  avatar: Object.freeze({
    src: '',
    filterPreset: 'duotone-cyan'
  }),
  standbyBackground: '',
  audio: Object.freeze({
    voiceEnabled: true,
    sfxEnabled: true,
    voiceVolume: 0.9,
    sfxVolume: 0.45
  }),
  pacing: 'full',
  exitEffect: 'mosaic',
  systemBadges: Object.freeze(['KRN 7.0', 'DRM/KMS', 'Graphics Card', 'PAM', 'WAYLAND'])
});

let currentConfig = structuredClone(DEFAULT_CONFIG);

/**
 * Parse a strict finite numeric value (rejecting null, empty strings, booleans, and non-finite inputs).
 */
function parseFiniteNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Clamp a numeric value within [min, max], warning and returning fallback if invalid.
 */
export function clampNumber(value, min, max, fallback) {
  const num = parseFiniteNumber(value);
  if (num === null) {
    console.warn(`[config] invalid numeric value "${value}", falling back to ${fallback}`);
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

/**
 * Parse a 3- or 6-digit hex color string into RGB channels.
 */
export function parseHexColor(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return { r, g, b, hex: `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toUpperCase() };
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return { r, g, b, hex: `#${clean}`.toUpperCase() };
  }
  return null;
}

function pickStr(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed : fallback;
}

function pickStrOrNum(value, fallback) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

function pickAllowEmptyStr(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback;
}

/**
 * Merge and validate partial raw config against DEFAULT_CONFIG.
 * Voice language is intentionally fixed (en-US) and never configurable here.
 */
export function normalizeConfig(raw = {}) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const parsedAccent = parseHexColor(safe.accentColor) || parseHexColor(DEFAULT_CONFIG.accentColor);

  const rawOp = safe.operator && typeof safe.operator === 'object' ? safe.operator : {};
  const rawSys = safe.system && typeof safe.system === 'object' ? safe.system : {};
  const rawBat = rawSys.battery && typeof rawSys.battery === 'object' ? rawSys.battery : {};
  const rawAvatar = safe.avatar && typeof safe.avatar === 'object' ? safe.avatar : {};
  const rawAudio = safe.audio && typeof safe.audio === 'object' ? safe.audio : {};
  const defOp = DEFAULT_CONFIG.operator;
  const defSys = DEFAULT_CONFIG.system;
  const defBat = defSys.battery;

  let introEnabled = DEFAULT_CONFIG.introEnabled;
  if (typeof safe.introEnabled === 'boolean') {
    introEnabled = safe.introEnabled;
  } else if (safe.introEnabled !== undefined) {
    console.warn(`[config] invalid introEnabled "${safe.introEnabled}", falling back to ${DEFAULT_CONFIG.introEnabled}`);
  }

  let allowSkip = DEFAULT_CONFIG.allowSkip;
  if (typeof safe.allowSkip === 'boolean') {
    allowSkip = safe.allowSkip;
  } else if (safe.allowSkip !== undefined) {
    console.warn(`[config] invalid allowSkip "${safe.allowSkip}", falling back to ${DEFAULT_CONFIG.allowSkip}`);
  }

  let theme = DEFAULT_CONFIG.theme;
  if (VALID_THEMES.has(safe.theme)) {
    theme = safe.theme;
  } else if (safe.theme !== undefined) {
    console.warn(`[config] invalid theme "${safe.theme}", falling back to "${DEFAULT_CONFIG.theme}"`);
  }

  let session = DEFAULT_CONFIG.session;
  if (typeof safe.session === 'string' && safe.session.trim()) {
    session = safe.session.trim();
  } else if (safe.session !== undefined) {
    console.warn(`[config] invalid session "${safe.session}", falling back to "${DEFAULT_CONFIG.session}"`);
  }

  let sessionTimeoutMs = DEFAULT_CONFIG.sessionTimeoutMs;
  if (safe.sessionTimeoutMs !== undefined) {
    sessionTimeoutMs = Math.round(clampNumber(safe.sessionTimeoutMs, 1000, 60000, DEFAULT_CONFIG.sessionTimeoutMs));
    const rawNum = parseFiniteNumber(safe.sessionTimeoutMs);
    if (rawNum !== null && (rawNum < 1000 || rawNum > 60000)) {
      console.warn(`[config] sessionTimeoutMs "${safe.sessionTimeoutMs}" out of range (1000-60000), clamped to ${sessionTimeoutMs}`);
    }
  }

  let exitEffect = DEFAULT_CONFIG.exitEffect;
  if (VALID_EXITS.has(safe.exitEffect)) {
    exitEffect = safe.exitEffect;
  } else if (safe.exitEffect !== undefined) {
    console.warn(`[config] invalid exitEffect "${safe.exitEffect}", falling back to "${DEFAULT_CONFIG.exitEffect}"`);
  }

  // Bidirectional avatarPath <-> avatar.src compatibility; prioritize non-empty avatarPath
  const rawAvatarPath = typeof safe.avatarPath === 'string' ? safe.avatarPath.trim() : '';
  if (safe.avatarPath !== undefined && typeof safe.avatarPath !== 'string') {
    console.warn(`[config] invalid avatarPath "${safe.avatarPath}", falling back to avatar.src/default`);
  }
  const rawAvatarSrc = typeof rawAvatar.src === 'string' ? rawAvatar.src.trim() : '';
  const resolvedAvatarSrc = rawAvatarPath || rawAvatarSrc || DEFAULT_CONFIG.avatarPath;

  // Bidirectional fast <-> pacing synchronization
  const hasValidFast = typeof safe.fast === 'boolean';
  if (safe.fast !== undefined && !hasValidFast) {
    console.warn(`[config] invalid fast "${safe.fast}", falling back to pacing/default`);
  }
  const hasValidPacing = VALID_PACINGS.has(safe.pacing);
  if (safe.pacing !== undefined && !hasValidPacing) {
    console.warn(`[config] invalid pacing "${safe.pacing}", falling back to fast/default`);
  }

  let fast = DEFAULT_CONFIG.fast;
  let pacing = DEFAULT_CONFIG.pacing;
  if (hasValidFast && hasValidPacing) {
    if (safe.fast !== (safe.pacing === 'fast')) {
      console.warn(`[config] conflicting fast (${safe.fast}) and pacing ("${safe.pacing}"); syncing to fast mode`);
    }
    fast = safe.fast || safe.pacing === 'fast';
    pacing = fast ? 'fast' : 'full';
  } else if (hasValidFast) {
    fast = safe.fast;
    pacing = fast ? 'fast' : 'full';
  } else if (hasValidPacing) {
    pacing = safe.pacing;
    fast = pacing === 'fast';
  }

  const normalizedBadges = Array.isArray(safe.systemBadges)
    ? safe.systemBadges
        .filter((b) => typeof b === 'string')
        .map((b) => b.trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const badges = normalizedBadges.length > 0
    ? normalizedBadges
    : [...DEFAULT_CONFIG.systemBadges];

  const opName = pickStrOrNum(rawOp.name, defOp.name);
  const opLoginName = pickStrOrNum(rawOp.loginName, opName.toLowerCase() || defOp.loginName);
  const parsedUid = rawOp.uid !== undefined ? parseFiniteNumber(rawOp.uid) : null;
  const opUid = parsedUid !== null && parsedUid >= 0 ? Math.floor(parsedUid) : defOp.uid;
  const opHome = pickStr(rawOp.home, `/home/${opLoginName}`);

  const parsedUptime = rawSys.uptimeSeconds !== undefined ? parseFiniteNumber(rawSys.uptimeSeconds) : null;
  const uptimeSeconds = parsedUptime !== null && parsedUptime >= 0 ? Math.floor(parsedUptime) : defSys.uptimeSeconds;

  const parsedBatPct = rawBat.percent !== undefined ? parseFiniteNumber(rawBat.percent) : null;
  const batPercent = parsedBatPct !== null ? Math.round(Math.min(100, Math.max(0, parsedBatPct))) : defBat.percent;

  return {
    introEnabled,
    allowSkip,
    theme,
    avatarPath: resolvedAvatarSrc,
    session,
    sessionTimeoutMs,
    fast,
    accentColor: parsedAccent.hex,
    operator: {
      name: opName,
      loginName: opLoginName,
      uid: opUid,
      home: opHome,
      id: pickStrOrNum(rawOp.id, defOp.id),
      role: pickStrOrNum(rawOp.role, defOp.role),
      host: pickStrOrNum(rawOp.host, defOp.host),
      shell: pickStr(rawOp.shell, defOp.shell),
      group: pickStr(rawOp.group, defOp.group),
      realm: pickStr(rawOp.realm, defOp.realm),
      lastLogin: pickStr(rawOp.lastLogin, defOp.lastLogin)
    },
    system: {
      osName: pickStr(rawSys.osName, defSys.osName),
      osVersion: pickStr(rawSys.osVersion, defSys.osVersion),
      osCodename: pickStr(rawSys.osCodename, defSys.osCodename),
      desktopEnv: pickStr(rawSys.desktopEnv, defSys.desktopEnv),
      displayServer: pickStr(rawSys.displayServer, defSys.displayServer),
      resolution: pickStr(rawSys.resolution, defSys.resolution),
      drmMode: pickStr(rawSys.drmMode, defSys.drmMode),
      arch: pickStr(rawSys.arch, defSys.arch),
      kernel: pickStr(rawSys.kernel, defSys.kernel),
      initSystem: pickStr(rawSys.initSystem, defSys.initSystem),
      pkgManager: pickStr(rawSys.pkgManager, defSys.pkgManager),
      filesystem: pickStr(rawSys.filesystem, defSys.filesystem),
      networkShort: pickStr(rawSys.networkShort, defSys.networkShort),
      networkSummary: pickStr(rawSys.networkSummary, defSys.networkSummary),
      securityTag: pickStr(rawSys.securityTag, defSys.securityTag),
      uefiStatus: pickStr(rawSys.uefiStatus, defSys.uefiStatus),
      tpmStatus: pickStr(rawSys.tpmStatus, defSys.tpmStatus),
      audioStack: pickStr(rawSys.audioStack, defSys.audioStack),
      uptimeSeconds,
      cpu: pickAllowEmptyStr(rawSys.cpu, defSys.cpu),
      gpu: pickAllowEmptyStr(rawSys.gpu, defSys.gpu),
      ram: pickAllowEmptyStr(rawSys.ram, defSys.ram),
      battery: {
        present: typeof rawBat.present === 'boolean' ? rawBat.present : defBat.present,
        device: pickStr(rawBat.device, defBat.device),
        badge: pickStr(rawBat.badge, defBat.badge),
        percent: batPercent,
        remaining: pickStr(rawBat.remaining, defBat.remaining),
        powerDetail: pickStr(rawBat.powerDetail, defBat.powerDetail),
        profile: pickStr(rawBat.profile, defBat.profile),
        temp: pickStr(rawBat.temp, defBat.temp)
      }
    },
    avatar: {
      src: resolvedAvatarSrc,
      filterPreset: VALID_FILTERS.has(rawAvatar.filterPreset)
        ? rawAvatar.filterPreset
        : DEFAULT_CONFIG.avatar.filterPreset
    },
    standbyBackground: typeof safe.standbyBackground === 'string' ? safe.standbyBackground.trim() : '',
    audio: {
      voiceEnabled: typeof rawAudio.voiceEnabled === 'boolean' ? rawAudio.voiceEnabled : DEFAULT_CONFIG.audio.voiceEnabled,
      sfxEnabled: typeof rawAudio.sfxEnabled === 'boolean' ? rawAudio.sfxEnabled : DEFAULT_CONFIG.audio.sfxEnabled,
      voiceVolume: rawAudio.voiceVolume !== undefined
        ? clampNumber(rawAudio.voiceVolume, 0, 1, DEFAULT_CONFIG.audio.voiceVolume)
        : DEFAULT_CONFIG.audio.voiceVolume,
      sfxVolume: rawAudio.sfxVolume !== undefined
        ? clampNumber(rawAudio.sfxVolume, 0, 1, DEFAULT_CONFIG.audio.sfxVolume)
        : DEFAULT_CONFIG.audio.sfxVolume
    },
    pacing,
    exitEffect,
    systemBadges: badges
  };
}

function parseBoolQueryParam(params, key) {
  const raw = params.get(key);
  if (raw === null) return null;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  console.warn(`[config] invalid URL ${key} "${raw}", ignoring`);
  return null;
}

/**
 * Apply URL query parameter overrides (?theme=light&filter=amber-terminal&pacing=fast&fast=1&allowSkip=1&exit=fade).
 */
function applyUrlOverrides(cfg) {
  const next = structuredClone(cfg);
  if (typeof window === 'undefined') return next;

  const params = new URLSearchParams(window.location.search);

  const theme = params.get('theme');
  if (theme !== null) {
    if (VALID_THEMES.has(theme)) next.theme = theme;
    else console.warn(`[config] invalid URL theme "${theme}", ignoring`);
  }

  const filter = params.get('filter');
  if (filter !== null && VALID_FILTERS.has(filter)) {
    next.avatar.filterPreset = filter;
  }

  const pacing = params.get('pacing');
  if (pacing !== null) {
    if (VALID_PACINGS.has(pacing)) {
      next.pacing = pacing;
      next.fast = pacing === 'fast';
    } else {
      console.warn(`[config] invalid URL pacing "${pacing}", ignoring`);
    }
  }

  const fastOverride = parseBoolQueryParam(params, 'fast');
  if (fastOverride !== null) {
    next.fast = fastOverride;
    next.pacing = fastOverride ? 'fast' : 'full';
  }

  const allowSkipOverride = parseBoolQueryParam(params, 'allowSkip');
  if (allowSkipOverride !== null) {
    next.allowSkip = allowSkipOverride;
  }

  const exit = params.get('exit');
  if (exit !== null) {
    if (VALID_EXITS.has(exit)) next.exitEffect = exit;
    else console.warn(`[config] invalid URL exit "${exit}", falling back to "${next.exitEffect}"`);
  }

  const accent = params.get('accent');
  const parsed = parseHexColor(accent);
  if (parsed) next.accentColor = parsed.hex;

  const timeoutParam = params.get('sessionTimeoutMs');
  if (timeoutParam !== null) {
    next.sessionTimeoutMs = Math.round(clampNumber(timeoutParam, 1000, 60000, next.sessionTimeoutMs));
  }

  return next;
}

/**
 * Load config.json cleanly with graceful fallback to defaults.
 */
export async function loadConfig(url = './config.json') {
  let loaded = {};
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) {
      loaded = await res.json();
    }
  } catch {
    // Fallback silently to defaults when running without HTTP server or missing file
  }
  currentConfig = applyUrlOverrides(normalizeConfig(loaded));
  applyVisualTokens(currentConfig);
  return getConfig();
}

/**
 * Apply theme, avatar filter, pacing, and accent color CSS custom properties to the DOM.
 */
export function applyVisualTokens(cfg = currentConfig) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const body = document.body;

  root.dataset.theme = cfg.theme;
  root.dataset.avatarFilter = cfg.avatar.filterPreset;

  if (body) {
    body.dataset.theme = cfg.theme;
    body.dataset.avatarFilter = cfg.avatar.filterPreset;
    body.dataset.pacing = cfg.pacing;
  }

  const rgb = parseHexColor(cfg.accentColor) || parseHexColor(DEFAULT_CONFIG.accentColor);
  root.style.setProperty('--accent-primary', rgb.hex);
  root.style.setProperty('--accent-rgb', `${rgb.r}, ${rgb.g}, ${rgb.b}`);
  root.style.setProperty('--accent-glow', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.38)`);
  root.style.setProperty('--accent-glow-strong', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.62)`);
}

export function getConfig() {
  return currentConfig;
}

export function setTheme(theme) {
  if (!VALID_THEMES.has(theme)) {
    console.warn(`[config] invalid theme "${theme}", keeping "${currentConfig.theme}"`);
    return currentConfig.theme;
  }
  currentConfig.theme = theme;
  applyVisualTokens(currentConfig);
  return currentConfig.theme;
}

export function setFilterPreset(preset) {
  if (!VALID_FILTERS.has(preset)) return currentConfig.avatar.filterPreset;
  currentConfig.avatar.filterPreset = preset;
  applyVisualTokens(currentConfig);
  return currentConfig.avatar.filterPreset;
}

export function setPacing(pacing) {
  if (!VALID_PACINGS.has(pacing)) {
    console.warn(`[config] invalid pacing "${pacing}", keeping "${currentConfig.pacing}"`);
    return currentConfig.pacing;
  }
  currentConfig.pacing = pacing;
  currentConfig.fast = pacing === 'fast';
  applyVisualTokens(currentConfig);
  return currentConfig.pacing;
}

export function setFast(fast) {
  if (typeof fast !== 'boolean') {
    console.warn(`[config] invalid fast "${fast}", keeping ${currentConfig.fast}`);
    return currentConfig.fast;
  }
  currentConfig.fast = fast;
  currentConfig.pacing = fast ? 'fast' : 'full';
  applyVisualTokens(currentConfig);
  return currentConfig.fast;
}

export function setExitEffect(effect) {
  if (!VALID_EXITS.has(effect)) {
    console.warn(`[config] invalid exitEffect "${effect}", keeping "${currentConfig.exitEffect}"`);
    return currentConfig.exitEffect;
  }
  currentConfig.exitEffect = effect;
  return currentConfig.exitEffect;
}

export function setAccentColor(hex) {
  const parsed = parseHexColor(hex);
  if (!parsed) return currentConfig.accentColor;
  currentConfig.accentColor = parsed.hex;
  applyVisualTokens(currentConfig);
  return currentConfig.accentColor;
}
