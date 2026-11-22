/**
 * Platform → device catalog for store screenshots.
 * Canonical session/template key: `{platform}/{device}` e.g. play/phone, ios/ipad.
 */

export const PLATFORMS = [
  { id: 'play', label: 'Play Store' },
  { id: 'ios', label: 'App Store' },
];

/** @type {Record<string, StoreTarget>} */
export const STORE_TARGETS = {
  'play/phone': {
    id: 'play/phone',
    platform: 'play',
    device: 'phone',
    label: 'Phone',
    fullLabel: 'Play Store · Phone',
    width: 1080,
    height: 1920,
    filename: 'screen',
    fastlaneFolder: 'phoneScreenshots',
    defaultFrame: 'pixel9',
  },
  'ios/iphone': {
    id: 'ios/iphone',
    platform: 'ios',
    device: 'iphone',
    label: 'iPhone',
    fullLabel: 'App Store · iPhone',
    width: 1290,
    height: 2796,
    filename: 'ios_screen',
    fastlaneFolder: 'phoneScreenshots',
    defaultFrame: 'iphone16-pro-max',
  },
  'ios/ipad': {
    id: 'ios/ipad',
    platform: 'ios',
    device: 'ipad',
    label: 'iPad',
    fullLabel: 'App Store · iPad',
    width: 2048,
    height: 2732,
    filename: 'ipad_screen',
    fastlaneFolder: 'tabletScreenshots',
    defaultFrame: 'ipad-pro-13',
  },
};

/** Legacy flat keys → canonical platform/device. */
export const LEGACY_STORE_ALIASES = {
  play: 'play/phone',
  android: 'play/phone',
  ios: 'ios/iphone',
  iphone: 'ios/iphone',
  'ios-tablet': 'ios/ipad',
  ipad: 'ios/ipad',
  feature: 'play/phone',
};

export const STORE_TARGET_IDS = Object.keys(STORE_TARGETS);

/** Device sizes shown in Home / TemplateGallery browse chips. */
export const BROWSE_STORE_IDS = ['play/phone', 'ios/iphone', 'ios/ipad'];

export function devicesForPlatform(platformId, { browse = false } = {}) {
  return STORE_TARGET_IDS.filter((id) => {
    if (STORE_TARGETS[id].platform !== platformId) return false;
    if (browse && !BROWSE_STORE_IDS.includes(id)) return false;
    return true;
  }).map((id) => STORE_TARGETS[id]);
}

/** Normalize any store string to a canonical catalog id. */
export function resolveStoreKey(store) {
  if (!store) return 'play/phone';
  if (STORE_TARGETS[store]) return store;
  if (LEGACY_STORE_ALIASES[store]) return LEGACY_STORE_ALIASES[store];
  // Platform-only → default device
  if (store === 'play') return 'play/phone';
  if (store === 'ios') return 'ios/iphone';
  return 'play/phone';
}

export function getStoreTarget(store) {
  return STORE_TARGETS[resolveStoreKey(store)] ?? STORE_TARGETS['play/phone'];
}

export function storeExportLabel(store, canvas) {
  const target = getStoreTarget(store);
  const w = canvas?.width ?? target.width;
  const h = canvas?.height ?? target.height;
  return `${target.fullLabel} · ${w}×${h}`;
}

/**
 * Gallery filter: `all` | platform id (`play`|`ios`) | full target id (`play/phone`).
 */
export function filterTemplatesByStore(templates, filter) {
  if (!filter || filter === 'all') return templates;
  if (filter === 'play' || filter === 'ios') {
    return templates.filter((t) => getStoreTarget(t.store).platform === filter);
  }
  const key = resolveStoreKey(filter);
  return templates.filter((t) => resolveStoreKey(t.store) === key);
}

/**
 * Two-level browse filters for Home / TemplateGallery.
 * platformFilter: 'all' | 'play' | 'ios'
 * deviceFilter: 'all' | target id
 */
export function browseFilterId(platformFilter, deviceFilter) {
  if (deviceFilter && deviceFilter !== 'all') return deviceFilter;
  if (platformFilter && platformFilter !== 'all') return platformFilter;
  return 'all';
}
