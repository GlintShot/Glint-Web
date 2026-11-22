import { describe, expect, it } from 'vitest';
import {
  DEVICE_FILTERS,
  deviceFilterToStore,
  filterByDevice,
  storeToDeviceFilter,
} from '../StoreBrowseFilters.jsx';

describe('DEVICE_FILTERS', () => {
  it('offers only the store slots that have shipped template packs', () => {
    expect(DEVICE_FILTERS.map((f) => f.id)).toEqual(['android-phone', 'iphone', 'ipad']);
  });

  it('never shows a disabled "coming soon" chip', () => {
    const disabled = DEVICE_FILTERS.filter((f) => f.disabled);
    expect(disabled).toEqual([]);
  });

  it('does not advertise TV, Wear OS or Chromebook', () => {
    const labels = DEVICE_FILTERS.map((f) => f.label.toLowerCase());
    for (const shelved of ['tv', 'wear', 'chromebook']) {
      expect(labels).not.toContain(shelved);
    }
  });

  it('maps every chip onto a real store target', () => {
    for (const filter of DEVICE_FILTERS) {
      expect(filter.stores.length).toBeGreaterThan(0);
      for (const store of filter.stores) {
        expect(deviceFilterToStore(filter.id)).toBeTruthy();
        expect(store).toMatch(/^(play|ios)\//);
      }
    }
  });
});

describe('storeToDeviceFilter', () => {
  it('maps the three shipping stores to their chips', () => {
    expect(storeToDeviceFilter('play/phone')).toBe('android-phone');
    expect(storeToDeviceFilter('ios/iphone')).toBe('iphone');
    expect(storeToDeviceFilter('ios/ipad')).toBe('ipad');
  });

  it('falls back to the Android phone chip for shelved or legacy stores', () => {
    expect(storeToDeviceFilter('play/tv')).toBe('android-phone');
    expect(storeToDeviceFilter('play/wear')).toBe('android-phone');
    expect(storeToDeviceFilter('ipad')).toBe('ipad');
    expect(storeToDeviceFilter(null)).toBe('android-phone');
  });
});

describe('deviceFilterToStore', () => {
  it('returns the canonical store id for each chip', () => {
    expect(deviceFilterToStore('android-phone')).toBe('play/phone');
    expect(deviceFilterToStore('iphone')).toBe('ios/iphone');
    expect(deviceFilterToStore('ipad')).toBe('ios/ipad');
  });

  it('defaults to the Play phone target for unknown or shelved chips', () => {
    expect(deviceFilterToStore('tv')).toBe('play/phone');
    expect(deviceFilterToStore('wear')).toBe('play/phone');
    expect(deviceFilterToStore(undefined)).toBe('play/phone');
  });
});

describe('filterByDevice', () => {
  const templates = [
    { id: 'a', store: 'play/phone' },
    { id: 'b', store: 'ios/iphone' },
    { id: 'c', store: 'ios/ipad' },
    { id: 'd', store: 'play/tablet-10' },
  ];

  it('returns everything for no filter', () => {
    expect(filterByDevice(templates, 'all')).toHaveLength(4);
    expect(filterByDevice(templates, null)).toHaveLength(4);
  });

  it('narrows to a single device', () => {
    expect(filterByDevice(templates, 'android-phone').map((t) => t.id)).toEqual(['a']);
    expect(filterByDevice(templates, 'iphone').map((t) => t.id)).toEqual(['b']);
    expect(filterByDevice(templates, 'ipad').map((t) => t.id)).toEqual(['c']);
  });

  it('treats an unknown chip id as "no filter" so stale state cannot blank the gallery', () => {
    // filterByDevice is fail-open by design: a chip id that no longer exists
    // (e.g. 'wear' after it was shelved, or a persisted selection) must not
    // hide every template. Callers only ever pass ids from DEVICE_FILTERS.
    expect(filterByDevice(templates, 'wear')).toEqual(templates);
  });
});
