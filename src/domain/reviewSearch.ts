import { applyTyporaSmartDashes } from './typography';
import type { Entry, LegacyDocument } from './types';

type Match =
  | { kind: 'legacy'; id: string; dayKey: string; document: LegacyDocument }
  | { kind: 'entry'; id: string; dayKey: string; entry: Entry };

// Edits replace the object. Old revisions can be collected with their cached text.
const textCache = new WeakMap<Entry | LegacyDocument, string>();

function searchableText(row: Entry | LegacyDocument): string {
  const cached = textCache.get(row);
  if (cached !== undefined) return cached;
  const raw = 'content' in row
    ? row.content
    : [...row.items, row.note, row.background ?? '', row.location ?? ''].join('\n');
  const text = applyTyporaSmartDashes(raw.toLowerCase());
  textCache.set(row, text);
  return text;
}

/** Days are newest first. Keep the full count but only allocate visible results. */
export function searchReview(
  days: string[],
  byDay: Map<string, Entry[]>,
  legacyByDay: Map<string, LegacyDocument>,
  query: string,
  limit: number
) {
  const needle = applyTyporaSmartDashes(query.trim().toLowerCase());
  const results: Match[] = [];
  let count = 0;
  if (!needle) return { results, count };
  for (const dayKey of days) {
    const document = legacyByDay.get(dayKey);
    if (document && searchableText(document).includes(needle)) {
      count++;
      if (count <= limit) results.push({ kind: 'legacy', id: document.id, dayKey, document });
    }
    const rows = byDay.get(dayKey);
    if (!rows) continue;
    for (let i = rows.length - 1; i >= 0; i--) {
      const entry = rows[i];
      if (!searchableText(entry).includes(needle)) continue;
      count++;
      if (count <= limit) results.push({ kind: 'entry', id: entry.id, dayKey, entry });
    }
  }
  return { results, count };
}
