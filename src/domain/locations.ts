import type { Entry } from './types';

export interface LocationUsage {
  name: string;
  count: number;
  lastSeen: number;
}

export function locationUsage(entries: Entry[]): LocationUsage[] {
  const usage = new Map<string, LocationUsage>();
  for (const entry of entries) {
    if (entry.deletedAt !== null || !entry.location) continue;
    const name = entry.location.trim();
    if (!name) continue;
    const current = usage.get(name) ?? { name, count: 0, lastSeen: 0 };
    current.count += 1;
    current.lastSeen = Math.max(current.lastSeen, entry.observedAt);
    usage.set(name, current);
  }
  return [...usage.values()].sort(
    (a, b) => b.lastSeen - a.lastSeen || b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')
  );
}

export function recentLocations(entries: Entry[], current = '', limit = 6): string[] {
  const currentName = current.trim();
  return locationUsage(entries)
    .map((item) => item.name)
    .filter((name) => name !== currentName)
    .slice(0, limit);
}

/** Standalone `@地点` lines in the original manuscript, without guessing inline @ mentions. */
export function legacyLocations(content: string): string[] {
  const names = new Set<string>();
  for (const match of content.matchAll(/^@(?!\[)([^\r\n]+)$/gm)) {
    const name = match[1].trim();
    if (name) names.add(name);
  }
  return [...names];
}
