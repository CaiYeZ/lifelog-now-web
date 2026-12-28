import { describe, expect, it } from 'vitest';
import {
  backfillDefaults,
  isBackfillDateKey,
  isBackfillTimeText,
  resolveBackfill
} from './backfill';
import { createEntry } from './entries';
import { dayKeyAt, localDateTimeToTimestamp } from './time';

describe('backfill moment resolution', () => {
  it('uses the chosen historical local reading, not the current clock', () => {
    const now = new Date(2026, 11, 28, 9, 30, 0);
    const result = resolveBackfill({
      date: '2026-12-27',
      time: '23:40',
      boundaryHour: 4,
      now
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const chosen = new Date(2026, 11, 27, 23, 40, 0);
    expect(result.moment.observedAt).toBe(chosen.getTime());
    expect(result.moment.offsetMinutes).toBe(chosen.getTimezoneOffset());
    expect(result.moment.dayKey).toBe('2026-12-27');
  });

  it('honours the lifelog day boundary for a backfilled late-night moment', () => {
    const now = new Date(2026, 11, 28, 9, 30, 0);
    const lateNight = resolveBackfill({
      date: '2026-12-28',
      time: '01:30',
      boundaryHour: 4,
      now
    });
    expect(lateNight.ok && lateNight.moment.dayKey).toBe('2026-12-27');
    const calendarDay = resolveBackfill({
      date: '2026-12-28',
      time: '01:30',
      boundaryHour: 0,
      now
    });
    expect(calendarDay.ok && calendarDay.moment.dayKey).toBe('2026-12-28');
  });

  it('rejects a future reading and accepts the current minute', () => {
    const now = new Date(2026, 11, 28, 9, 30, 42);
    expect(resolveBackfill({ date: '2026-12-28', time: '09:31', boundaryHour: 4, now }).ok).toBe(false);
    expect(resolveBackfill({ date: '2026-12-29', time: '00:00', boundaryHour: 4, now }).ok).toBe(false);
    const current = resolveBackfill({ date: '2026-12-28', time: '09:30', boundaryHour: 4, now });
    expect(current.ok).toBe(true);
    expect(current.ok && current.moment.observedAt).toBe(new Date(2026, 11, 28, 9, 30, 0).getTime());
  });

  it('reports empty, malformed and nonexistent calendar readings', () => {
    const now = new Date(2026, 11, 28, 9, 30, 0);
    for (const input of [
      { date: '', time: '09:00' },
      { date: '2026-12-27', time: '' },
      { date: '2026-02-30', time: '09:00' },
      { date: '2026-12-27', time: '24:00' },
      { date: '2026-12-27', time: '09:60' }
    ]) {
      const result = resolveBackfill({ ...input, boundaryHour: 4, now });
      expect(result.ok, JSON.stringify(input)).toBe(false);
    }
    expect(() => localDateTimeToTimestamp('2026-12-27', '9')).toThrow();
  });

  it('offers the device calendar date and clock as defaults', () => {
    const now = new Date(2026, 0, 5, 7, 8, 30);
    expect(backfillDefaults(now)).toEqual({ date: '2026-01-05', time: '07:08' });
  });

  it('validates stored draft values', () => {
    expect(isBackfillDateKey('2026-12-27')).toBe(true);
    expect(isBackfillDateKey('2026-02-30')).toBe(false);
    expect(isBackfillDateKey(20261227)).toBe(false);
    expect(isBackfillTimeText('00:00')).toBe(true);
    expect(isBackfillTimeText('23:59')).toBe(true);
    expect(isBackfillTimeText('24:00')).toBe(false);
    expect(isBackfillTimeText('9:00')).toBe(false);
  });
});

describe('backfilled entries', () => {
  it('carry the chosen moment, its timezone offset and the backfill flag', () => {
    const now = new Date(2026, 11, 28, 9, 30, 0);
    const chosen = new Date(2026, 11, 27, 23, 40, 0);
    const entry = createEntry(
      {
        now,
        observedAt: chosen.getTime(),
        offsetMinutes: chosen.getTimezoneOffset(),
        dayKey: dayKeyAt(chosen.getTime(), chosen.getTimezoneOffset(), 4),
        backfilled: true,
        mode: 'now',
        items: ['补记的事'],
        note: '',
        background: '当时在听的歌',
        location: null
      },
      'device-A'
    );
    expect(entry.observedAt).toBe(chosen.getTime());
    expect(entry.offsetMinutes).toBe(chosen.getTimezoneOffset());
    expect(entry.dayKey).toBe('2026-12-27');
    expect(entry.backfilled).toBe(true);
    expect(entry.mode).toBe('now');
  });

  it('leaves real-time entries without the flag', () => {
    const entry = createEntry(
      {
        now: new Date(2026, 11, 28, 9, 30, 0),
        mode: 'cutoff',
        items: ['现在的事'],
        note: '',
        background: null,
        location: null
      },
      'device-A'
    );
    expect('backfilled' in entry).toBe(false);
  });
});
