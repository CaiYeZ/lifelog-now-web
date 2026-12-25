import { countLegacyTimeBlocks } from './legacy';
import { parseDateKey } from './time';
import type { Entry, LegacyDocument } from './types';

export const DAY_MS = 86_400_000;

export interface ActivityDatum {
  count: number;
  newEntries: number;
  legacyBlocks: number;
}

/** Activity means "how many time blocks were left", never duration or a score. */
export function buildActivityMap(
  entries: Entry[],
  legacyDocuments: LegacyDocument[]
): Map<string, ActivityDatum> {
  const map = new Map<string, ActivityDatum>();
  const ensure = (dayKey: string): ActivityDatum => {
    const existing = map.get(dayKey);
    if (existing) return existing;
    const created = { count: 0, newEntries: 0, legacyBlocks: 0 };
    map.set(dayKey, created);
    return created;
  };
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue;
    const day = ensure(entry.dayKey);
    day.newEntries += 1;
    day.count += 1;
  }
  for (const document of legacyDocuments) {
    const day = ensure(document.dayKey);
    const blocks = countLegacyTimeBlocks(document.content);
    day.legacyBlocks += blocks;
    day.count += blocks;
  }
  return map;
}

export function activityIntensity(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 4) return 2;
  if (count <= 7) return 3;
  return 4;
}

export interface ActivityCalendar {
  year: number;
  /** Column (0-based week) and row (0=Monday … 6=Sunday). */
  cells: { dayKey: string; week: number; weekday: number; inYear: boolean }[];
  weekCount: number;
  monthLabels: { month: number; week: number }[];
}

export function buildActivityCalendar(year: number): ActivityCalendar {
  const cells: ActivityCalendar['cells'] = [];
  const monthLabels: ActivityCalendar['monthLabels'] = [];
  let weekCount = 0;
  let lastLabelWeek = -1;
  for (let month = 1; month <= 12; month += 1) {
    const monthStart = Date.UTC(year, month - 1, 1);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (let date = 1; date <= daysInMonth; date += 1) {
      const timestamp = Date.UTC(year, month - 1, date);
      const dayKey = `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
      const weekday = (new Date(timestamp).getUTCDay() + 6) % 7;
      const dayOfYear = Math.floor((timestamp - Date.UTC(year, 0, 1)) / DAY_MS);
      // 1 Jan 0000-style reference: any Monday works because weeks are relative.
      const firstWeekday = (new Date(Date.UTC(year, 0, 1)).getUTCDay() + 6) % 7;
      const week = Math.floor((dayOfYear + firstWeekday) / 7);
      cells.push({ dayKey, week, weekday, inYear: true });
      weekCount = Math.max(weekCount, week + 1);
      if (date === 1 && week !== lastLabelWeek) {
        monthLabels.push({ month, week });
        lastLabelWeek = week;
      }
    }
  }
  return { year, cells, weekCount, monthLabels };
}

export function firstRecordedDay(
  entries: Entry[],
  legacyDocuments: LegacyDocument[]
): string | null {
  const days = [
    ...entries.filter((entry) => entry.deletedAt === null).map((entry) => entry.dayKey),
    ...legacyDocuments.map((document) => document.dayKey)
  ].sort();
  return days[0] ?? null;
}

export function addDaysToKey(dayKey: string, days: number): string {
  const { year, month, day } = parseDateKey(dayKey);
  const date = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}
