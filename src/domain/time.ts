const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * `offsetMinutes` uses JavaScript's getTimezoneOffset convention:
 * UTC − local time (Asia/Shanghai is -480).
 */
export function localPseudoDate(timestamp: number, offsetMinutes: number): Date {
  return new Date(timestamp - offsetMinutes * 60_000);
}

export function formatClock(timestamp: number, offsetMinutes: number): string {
  const d = localPseudoDate(timestamp, offsetMinutes);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export function localDateKey(timestamp: number, offsetMinutes: number): string {
  const d = localPseudoDate(timestamp, offsetMinutes);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * A "lifelog day" can start before midnight. With boundary 4, 01:42 belongs to yesterday.
 * The result is persisted with the observation, so changing the setting later never moves
 * an old record to another day. The wall-clock time printed on the entry never changes.
 */
export function dayKeyAt(
  timestamp: number,
  offsetMinutes: number,
  boundaryHour = 4
): string {
  if (!Number.isFinite(boundaryHour) || boundaryHour < 0 || boundaryHour > 12) {
    throw new RangeError('day boundary must be between 0 and 12');
  }
  const d = new Date(timestamp - offsetMinutes * 60_000 - boundaryHour * HOUR_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function currentDayKey(now = new Date(), boundaryHour = 4): string {
  return dayKeyAt(now.getTime(), now.getTimezoneOffset(), boundaryHour);
}

export function parseDateKey(key: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) throw new RangeError(`invalid date key: ${key}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`invalid calendar date: ${key}`);
  }
  return { year, month, day };
}

export function dateKeyToUtc(key: string): number {
  const { year, month, day } = parseDateKey(key);
  return Date.UTC(year, month - 1, day);
}

export function shiftDateKey(key: string, days: number): string {
  const d = new Date(dateKeyToUtc(key) + days * DAY_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function dayOfWeek(key: string): number {
  return new Date(dateKeyToUtc(key)).getUTCDay();
}

export function formatDayTitle(key: string): string {
  const { year, month, day } = parseDateKey(key);
  return `${year}年${month}月${day}日 · ${WEEKDAYS[dayOfWeek(key)]}`;
}

export function formatShortDate(key: string): string {
  const { month, day } = parseDateKey(key);
  return `${month}月${day}日`;
}

export function formatMonthTitle(key: string): string {
  const { year, month } = parseDateKey(key);
  return `${year}年${month}月`;
}

export function relativeDayLabel(key: string, todayKey: string): string {
  const diff = Math.round((dateKeyToUtc(key) - dateKeyToUtc(todayKey)) / DAY_MS);
  if (diff === 0) return '今天';
  if (diff === -1) return '昨天';
  if (diff === -2) return '前天';
  if (diff === 1) return '明天';
  return formatShortDate(key);
}

export function formatDateTime(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTimeOnly(timestamp: number): string {
  const d = new Date(timestamp);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function clockOffsetFor(now: Date): { observedAt: number; offsetMinutes: number } {
  return { observedAt: now.getTime(), offsetMinutes: now.getTimezoneOffset() };
}

/**
 * Turn a local calendar date (YYYY-MM-DD) and wall-clock time (HH:mm) into the
 * instant the device would have shown that reading. The timezone offset is taken
 * at the chosen instant, so a past date in another DST period keeps its own offset.
 */
export function localDateTimeToTimestamp(
  dateKey: string,
  timeText: string
): { observedAt: number; offsetMinutes: number } {
  const { year, month, day } = parseDateKey(dateKey);
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeText.trim());
  if (!match) throw new RangeError(`invalid clock time: ${timeText}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) throw new RangeError(`invalid clock time: ${timeText}`);
  const local = new Date(year, month - 1, day, hours, minutes, 0, 0);
  // A daylight-saving jump can skip a wall-clock reading; never silently move it.
  if (
    local.getFullYear() !== year ||
    local.getMonth() !== month - 1 ||
    local.getDate() !== day ||
    local.getHours() !== hours ||
    local.getMinutes() !== minutes
  ) {
    throw new RangeError(`local time does not exist: ${dateKey} ${timeText}`);
  }
  return { observedAt: local.getTime(), offsetMinutes: local.getTimezoneOffset() };
}
