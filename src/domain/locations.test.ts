import { describe, expect, it } from 'vitest';
import { createEntry } from './entries';
import { legacyLocations, locationUsage, recentLocations } from './locations';

function entry(location: string | null, observedAt: number, actor = 'device') {
  return createEntry({
    now: new Date(observedAt),
    observedAt,
    dayKey: '2026-12-25',
    mode: 'cutoff',
    items: ['事项'],
    note: '',
    background: null,
    location
  }, actor);
}

describe('location helpers', () => {
  it('lists unique recent locations and excludes the current value', () => {
    const entries = [entry('株洲', 1000), entry('长沙', 3000), entry('株洲', 2000), entry(null, 4000)];
    expect(locationUsage(entries).map((item) => item.name)).toEqual(['长沙', '株洲']);
    expect(recentLocations(entries, '长沙')).toEqual(['株洲']);
  });

  it('reads only standalone legacy location lines for filtering', () => {
    expect(legacyLocations('@株洲\n\n- 上课@公共楼\n\n> @不是地点\n\n@长沙\n')).toEqual(['株洲', '长沙']);
  });
});
