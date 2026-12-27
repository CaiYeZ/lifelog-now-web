import { formatClock, parseDateKey } from './time';
import { BACKGROUND_KIND_LABEL, backgroundKindOf, MODE_LABEL, type Entry } from './types';

export interface MarkdownFile {
  dayKey: string;
  filename: string;
  content: string;
}

function compareEntries(a: Entry, b: Entry): number {
  return a.observedAt - b.observedAt || a.createdAt - b.createdAt ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort(compareEntries);
}

export function upsertSorted(entries: Entry[], entry: Entry): Entry[] {
  const next = entries.slice();
  const previous = next.findIndex((row) => row.id === entry.id);
  if (previous >= 0) next.splice(previous, 1);
  let low = 0;
  let high = next.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (compareEntries(next[mid], entry) < 0) low = mid + 1;
    else high = mid;
  }
  next.splice(low, 0, entry);
  return next;
}

function renderNote(note: string): string[] {
  if (!note) return [];
  return note.split('\n').map((line) => (line.trim() ? `> ${line}` : '>'));
}

/**
 * Render one observation in the same visual language as the user's Typora logs:
 * bold HH:mm + mode, plain bullet items, then an interleaved blockquote for thoughts.
 */
export function renderEntryMarkdown(entry: Entry): string {
  const lines: string[] = [
    `**${formatClock(entry.observedAt, entry.offsetMinutes)} ${MODE_LABEL[entry.mode]}**`,
    ''
  ];
  const facts = [...entry.items];
  if (entry.background) {
    facts.push(`${BACKGROUND_KIND_LABEL[backgroundKindOf(entry.backgroundKind)]}：${entry.background}`);
  }
  if (facts.length) {
    lines.push(...facts.map((fact) => `- ${fact}`), '');
  }
  const noteLines = renderNote(entry.note);
  if (noteLines.length) lines.push(...noteLines, '');
  return lines.join('\n').trimEnd();
}

/**
 * There are no guessed intervals or duration summaries here. Every fact stays under the
 * exact clock reading and one of the three modes from the book.
 */
export function renderDailyMarkdown(entries: Entry[], dayKey: string): string {
  parseDateKey(dayKey);
  const active = sortEntries(
    entries.filter((entry) => entry.deletedAt === null && entry.dayKey === dayKey)
  );
  if (!active.length) return '';

  const sections: string[] = [];
  let shownLocation: string | null = null;
  for (const entry of active) {
    if (entry.location && entry.location !== shownLocation) {
      sections.push(`@${entry.location}`);
      shownLocation = entry.location;
    }
    sections.push(renderEntryMarkdown(entry));
  }
  return `${sections.join('\n\n')}\n`;
}

export function generateMarkdownFiles(entries: Entry[]): MarkdownFile[] {
  const byDay = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue;
    const group = byDay.get(entry.dayKey);
    if (group) group.push(entry);
    else byDay.set(entry.dayKey, [entry]);
  }
  return [...byDay.keys()].sort().map((dayKey) => ({
    dayKey,
    filename: `${dayKey}.md`,
    content: renderDailyMarkdown(byDay.get(dayKey)!, dayKey)
  }));
}
