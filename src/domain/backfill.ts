import { dayKeyAt, formatClock, localDateTimeToTimestamp, localDateKey, parseDateKey } from './time';

export interface BackfillMoment {
  observedAt: number;
  offsetMinutes: number;
  dayKey: string;
}

export type BackfillResolution =
  | { ok: true; moment: BackfillMoment }
  | { ok: false; error: string };

/**
 * Resolve a backfilled date + clock reading against the real current time.
 * Backfilling records something that already happened for a missed moment, so
 * a reading later than now is rejected instead of being silently clamped.
 */
export function resolveBackfill(input: {
  date: string;
  time: string;
  boundaryHour: number;
  now: Date;
}): BackfillResolution {
  const { date, time, boundaryHour, now } = input;
  if (!date.trim() || !time.trim()) {
    return { ok: false, error: '请选择要补记的日期和时刻。' };
  }
  let parsed: { observedAt: number; offsetMinutes: number };
  try {
    parsed = localDateTimeToTimestamp(date, time);
  } catch {
    return { ok: false, error: '这个日期或时刻无效，请重新选择。' };
  }
  if (parsed.observedAt > now.getTime()) {
    return { ok: false, error: '补记只能记录已经过去的时刻，不能晚于现在。' };
  }
  return {
    ok: true,
    moment: {
      observedAt: parsed.observedAt,
      offsetMinutes: parsed.offsetMinutes,
      dayKey: dayKeyAt(parsed.observedAt, parsed.offsetMinutes, boundaryHour)
    }
  };
}

/** Initial values for the backfill picker: the device's current calendar day and clock. */
export function backfillDefaults(now: Date): { date: string; time: string } {
  const offsetMinutes = now.getTimezoneOffset();
  return {
    date: localDateKey(now.getTime(), offsetMinutes),
    time: formatClock(now.getTime(), offsetMinutes)
  };
}

export function isBackfillDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    parseDateKey(value);
    return true;
  } catch {
    return false;
  }
}

export function isBackfillTimeText(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
