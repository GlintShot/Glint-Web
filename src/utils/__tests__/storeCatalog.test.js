import { describe, expect, it } from 'vitest';
import {
  PLATFORMS,
  STORE_TARGET_IDS,
  STORE_TARGETS,
  browseFilterId,
  devicesForPlatform,
  filterTemplatesByStore,
  getStoreTarget,
  resolveStoreKey,
  storeExportLabel,
} from '../storeCatalog.js';

describe('storeCatalog', () => {
  it('lists Play and App Store platforms', () => {
    expect(PLATFORMS.map((p) => p.id)).toEqual(['play', 'ios']);
  });

  it('exposes exactly the three shipping store targets', () => {
    expect(STORE_TARGET_IDS).toEqual(['play/phone', 'ios/iphone', 'ios/ipad']);
  });

  it('does not model shelved form factors', () => {
    for (const shelved of ['play/tv', 'play/wear', 'play/chromebook', 'play/tablet-7', 'play/tablet-10']) {
      expect(STORE_TARGET_IDS).not.toContain(shelved);
      expect(STORE_TARGETS[shelved]).toBeUndefined();
    }
  });

  it('resolves legacy flat keys to canonical ids', () => {
    expect(resolveStoreKey('play')).toBe('play/phone');
    expect(resolveStoreKey('android')).toBe('play/phone');
    expect(resolveStoreKey('ios')).toBe('ios/iphone');
    expect(resolveStoreKey('ios-tablet')).toBe('ios/ipad');
    expect(resolveStoreKey('ipad')).toBe('ios/ipad');
    expect(resolveStoreKey(null)).toBe('play/phone');
    expect(resolveStoreKey('unknown-store')).toBe('play/phone');
  });

  it('maps browse device chips to blank-board stores', async () => {
    const { deviceFilterToStore } = await import('../../components/StoreBrowseFilters.jsx');
    expect(deviceFilterToStore('android-phone')).toBe('play/phone');
    expect(deviceFilterToStore('iphone')).toBe('ios/iphone');
    expect(deviceFilterToStore('ipad')).toBe('ios/ipad');
  });

  it('keeps already-canonical ids', () => {
    expect(resolveStoreKey('play/phone')).toBe('play/phone');
    expect(resolveStoreKey('ios/ipad')).toBe('ios/ipad');
  });

  it('degrades a shelved store key to the Play phone default', () => {
    expect(resolveStoreKey('play/tv')).toBe('play/phone');
    expect(resolveStoreKey('play/wear')).toBe('play/phone');
    expect(resolveStoreKey('play/tablet-10')).toBe('play/phone');
  });

  it('returns catalog metadata for targets', () => {
    const phone = getStoreTarget('play');
    expect(phone.width).toBe(1080);
    expect(phone.height).toBe(1920);
    expect(phone.fastlaneFolder).toBe('phoneScreenshots');

    const ipad = getStoreTarget('ios/ipad');
    expect(ipad.width).toBe(2048);
    expect(ipad.height).toBe(2732);
    expect(ipad.fastlaneFolder).toBe('tabletScreenshots');
  });

  it('lists devices for a platform', () => {
    const play = devicesForPlatform('play');
    expect(play.every((d) => d.platform === 'play')).toBe(true);
    expect(play.map((d) => d.id)).toEqual(['play/phone']);

    const ios = devicesForPlatform('ios');
    expect(ios.map((d) => d.id)).toEqual(['ios/iphone', 'ios/ipad']);
  });

  it('limits browse devices to phone / iPhone / iPad', () => {
    expect(devicesForPlatform('play', { browse: true }).map((d) => d.id)).toEqual([
      'play/phone',
    ]);
    expect(devicesForPlatform('ios', { browse: true }).map((d) => d.id)).toEqual([
      'ios/iphone',
      'ios/ipad',
    ]);
  });

  it('builds export labels with canvas override size', () => {
    expect(storeExportLabel('play/phone')).toContain('1080×1920');
    expect(storeExportLabel('ios/ipad', { width: 100, height: 200 })).toBe(
      'App Store · iPad · 100×200',
    );
  });

  it('filters templates by platform or device', () => {
    const templates = [
      { id: 'a', store: 'play' },
      { id: 'b', store: 'play/phone' },
      { id: 'c', store: 'ios' },
      { id: 'd', store: 'ios/ipad' },
    ];
    expect(filterTemplatesByStore(templates, 'all')).toHaveLength(4);
    expect(filterTemplatesByStore(templates, 'play').map((t) => t.id)).toEqual(['a', 'b']);
    expect(filterTemplatesByStore(templates, 'ios').map((t) => t.id)).toEqual(['c', 'd']);
    expect(filterTemplatesByStore(templates, 'ios/ipad').map((t) => t.id)).toEqual(['d']);
    expect(filterTemplatesByStore(templates, 'ios-tablet').map((t) => t.id)).toEqual(['d']);
  });

  it('builds browse filter ids', () => {
    expect(browseFilterId('all', 'all')).toBe('all');
    expect(browseFilterId('play', 'all')).toBe('play');
    expect(browseFilterId('ios', 'ios/ipad')).toBe('ios/ipad');
  });

  it('keeps STORE_TARGETS ids self-consistent', () => {
    for (const [id, target] of Object.entries(STORE_TARGETS)) {
      expect(target.id).toBe(id);
      expect(id.startsWith(`${target.platform}/`)).toBe(true);
    }
  });
});
