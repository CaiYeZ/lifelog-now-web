import { describe, expect, it } from 'vitest';
import { chronologicalPreviousLocations, orderDayEntries } from './timeline';

describe('capture timeline ordering', () => {
  it('reverses only the display order without mutating the chronological list', () => {
    const chronological = ['早', '中', '晚'];
    expect(orderDayEntries(chronological, 'desc')).toEqual(['晚', '中', '早']);
    expect(chronological).toEqual(['早', '中', '晚']);
    expect(orderDayEntries(chronological, 'asc')).toBe(chronological);
  });

  it('keeps location-change suppression tied to chronological neighbours', () => {
    const previous = chronologicalPreviousLocations([
      { id: 'a', location: '株洲' },
      { id: 'b', location: null },
      { id: 'c', location: '长沙' }
    ]);
    expect(previous.get('a')).toBeNull();
    expect(previous.get('b')).toBe('株洲');
    expect(previous.get('c')).toBeNull();
  });
});
