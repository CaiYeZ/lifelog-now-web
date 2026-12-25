import { describe, expect, it } from 'vitest';
import {
  dateKeyToUtc,
  dayKeyAt,
  formatClock,
  formatDayTitle,
  formatShortDate,
  relativeDayLabel,
  shiftDateKey
} from './time';

describe('recorded-clock semantics', () => {
  it('formats the actual clock reading in the captured timezone', () => {
    const instant = Date.UTC(2026, 11, 25, 9, 25, 42);
    expect(formatClock(instant, -480)).toBe('17:25');
    expect(formatClock(instant, 0)).toBe('09:25');
  });

  it('assigns a late-night observation to the configured lifelog day', () => {
    const oneFortyTwo = Date.UTC(2026, 11, 24, 17, 42); // 2026-12-25 01:42 at UTC+8
    expect(dayKeyAt(oneFortyTwo, -480, 4)).toBe('2026-12-24');
    expect(dayKeyAt(oneFortyTwo, -480, 0)).toBe('2026-12-25');
  });

  it('does not apply a boundary before the boundary hour', () => {
    const elevenPm = Date.UTC(2026, 11, 25, 15, 0); // 23:00 at UTC+8
    expect(dayKeyAt(elevenPm, -480, 4)).toBe('2026-12-25');
  });

  it('handles month and year boundaries and rejects invalid keys', () => {
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28');
    expect(dateKeyToUtc('2026-12-25')).toBe(Date.UTC(2026, 11, 25));
    expect(() => shiftDateKey('2026-02-30', 0)).toThrow();
  });

  it('formats friendly day labels', () => {
    expect(formatDayTitle('2026-12-25')).toBe('2026年12月25日 · 星期五');
    expect(formatShortDate('2026-12-25')).toBe('12月25日');
    expect(relativeDayLabel('2026-12-25', '2026-12-25')).toBe('今天');
    expect(relativeDayLabel('2026-12-24', '2026-12-25')).toBe('昨天');
  });
});
