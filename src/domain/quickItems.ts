export const QUICK_ITEMS_KEY = 'lifelog.quickItems.v1';
export const MAX_QUICK_ITEMS = 24;
export const MAX_QUICK_ITEM_LENGTH = 40;

export function normalizeQuickItem(raw: string): string {
  return raw
    .replace(/^\s*[-*•]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUICK_ITEM_LENGTH);
}

/** Stored shortcuts are text the user created; no entry frequency is consulted. */
export function parseStoredQuickItems(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(
      parsed
        .filter((value): value is string => typeof value === 'string')
        .map(normalizeQuickItem)
        .filter(Boolean)
    )].slice(0, MAX_QUICK_ITEMS);
  } catch {
    return [];
  }
}

export function addQuickItem(
  items: string[],
  raw: string
): { items: string[] } | { error: string } {
  const item = normalizeQuickItem(raw);
  if (!item) return { error: '请先写下要固定为常写的事项。' };
  if (items.includes(item)) return { error: '这个事项已经在常写里了。' };
  if (items.length >= MAX_QUICK_ITEMS) {
    return { error: `常写最多保留 ${MAX_QUICK_ITEMS} 项，可以先删掉不常用的。` };
  }
  return { items: [...items, item] };
}

export function removeQuickItem(items: string[], item: string): string[] {
  return items.filter((value) => value !== item);
}
