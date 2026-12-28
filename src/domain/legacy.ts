import { textMatches } from './textMatches';
import type { LegacyDocument, LegacyRevision } from './types';
import { parseDateKey } from './time';

export const DAILY_LOG_FILENAME = /^(\d{4}-\d{2}-\d{2})\.md$/i;

export type LegacyBlock =
  | { type: 'heading'; text: string }
  | { type: 'location'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'quote'; lines: string[] }
  | { type: 'paragraph'; lines: string[] }
  | { type: 'code'; lines: string[] }
  | { type: 'rule' };

export interface ImportedLegacyFile {
  dayKey: string;
  sourcePath: string;
  content: string;
}

// Only eligible dates are present. A null value means a previewed addition.
export type LegacyImportBase = Map<string, LegacyDocument | null>;

export interface LegacyImportPlan {
  base: LegacyImportBase;
  additions: LegacyDocument[];
  updates: LegacyDocument[];
  unchanged: LegacyDocument[];
  /** Dates that already contain a visible new-format record, so their old manuscript is not imported. */
  skippedRecorded: ImportedLegacyFile[];
  next: LegacyDocument[];
}

/** Small deterministic content fingerprint; this is for change detection, not security. */
export function legacyContentHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeLegacyContent(content: string): string {
  return content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function legacyDocumentId(dayKey: string): string {
  return `legacy-${dayKey}`;
}

export function createLegacyDocument(
  input: ImportedLegacyFile,
  now = Date.now()
): LegacyDocument {
  parseDateKey(input.dayKey);
  const content = normalizeLegacyContent(input.content);
  const contentHash = legacyContentHash(content);
  return {
    id: legacyDocumentId(input.dayKey),
    dayKey: input.dayKey,
    sourcePath: input.sourcePath,
    content,
    contentHash,
    importedAt: now,
    history: [],
    deletedAt: null
  };
}

function snapshotOf(document: LegacyDocument): LegacyRevision {
  return {
    content: document.content,
    contentHash: document.contentHash,
    sourcePath: document.sourcePath,
    importedAt: document.importedAt
  };
}

/**
 * Build a read-only import plan. Nothing is truncated or auto-corrected.
 * Same content is a no-op; changed source text keeps the previous revision.
 */
export function planLegacyImport(
  existingDocuments: LegacyDocument[],
  incomingFiles: ImportedLegacyFile[],
  now = Date.now(),
  recordedDayKeys: Iterable<string> = []
): LegacyImportPlan {
  const recordedDays = new Set(recordedDayKeys);
  const byDay = new Map<string, ImportedLegacyFile>();
  for (const file of incomingFiles) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(file.dayKey)) continue;
    parseDateKey(file.dayKey);
    if (!byDay.has(file.dayKey)) byDay.set(file.dayKey, file);
  }

  const existing = new Map(existingDocuments.map((document) => [document.id, document]));
  const base: LegacyImportBase = new Map();
  const additions: LegacyDocument[] = [];
  const updates: LegacyDocument[] = [];
  const unchanged: LegacyDocument[] = [];
  const skippedRecorded: ImportedLegacyFile[] = [];

  for (const [dayKey, file] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (recordedDays.has(dayKey)) {
      skippedRecorded.push(file);
      continue;
    }
    const id = legacyDocumentId(dayKey);
    const current = existing.get(id);
    base.set(id, current ?? null);
    const normalized = normalizeLegacyContent(file.content);
    const contentHash = legacyContentHash(normalized);
    if (!current) {
      const created = createLegacyDocument(file, now);
      additions.push(created);
      existing.set(id, created);
      continue;
    }
    if (!current.deletedAt && current.contentHash === contentHash) {
      unchanged.push(current);
      continue;
    }
    const history = current.contentHash === contentHash
      ? current.history
      : [
          ...current.history,
          ...(current.history.some((revision) => revision.contentHash === current.contentHash)
            ? []
            : [snapshotOf(current)])
        ];
    const updated: LegacyDocument = {
      ...current,
      sourcePath: file.sourcePath,
      content: normalized,
      contentHash,
      importedAt: now,
      history,
      deletedAt: null
    };
    updates.push(updated);
    existing.set(id, updated);
  }

  return {
    base,
    additions,
    updates,
    unchanged,
    skippedRecorded,
    next: [...existing.values()].sort((a, b) => a.dayKey.localeCompare(b.dayKey))
  };
}

export function countLegacyTimeBlocks(content: string): number {
  return [...content.matchAll(/^\s*\*\*[^*\r\n]+\*\*\s*$/gm)].length;
}

function isLegacyLocation(line: string): boolean {
  return /^@\S/.test(line) && !/^@\[/.test(line);
}

/**
 * Keep the manuscript's shape without interpreting its meaning. Only widely
 * understood Markdown block markers are grouped for display; every other line
 * is shown verbatim (inline links/tags are handled by RichText).
 */
export function parseLegacyBlocks(content: string): LegacyBlock[] {
  const lines = normalizeLegacyContent(content).split('\n');
  const blocks: LegacyBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const fence = /^\s*```/.exec(line);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'code', lines: codeLines });
      continue;
    }
    const heading = /^\s*\*\*([^*\r\n]+)\*\*\s*$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', text: heading[1].trim() });
      index += 1;
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      blocks.push({ type: 'rule' });
      index += 1;
      continue;
    }
    if (isLegacyLocation(line)) {
      blocks.push({ type: 'location', text: line.trim().replace(/^@/, '') });
      index += 1;
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }
    // Always consume the unmatched line, even if block boundary rules change.
    const paragraphLines: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^\s*```/.test(lines[index]) &&
      !/^\s*\*\*[^*\r\n]+\*\*\s*$/.test(lines[index]) &&
      !/^\s*---+\s*$/.test(lines[index]) &&
      !isLegacyLocation(lines[index]) &&
      !/^\s*[-*+]\s+/.test(lines[index]) &&
      !/^\s*>/.test(lines[index])
    ) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push({ type: 'paragraph', lines: paragraphLines });
  }
  return blocks;
}

/** Visible-ish plain text used for search snippets and day-card previews. */
export function legacyPlainText(content: string): string {
  return content
    .split('\n')
    .filter((line) => !/^\s*```/.test(line) && !/^\s*---+\s*$/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:>\s?|[-*+]\s+)/, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|`/g, '')
        .replace(/^\s*@/, '')
        .trim()
    )
    .filter(Boolean)
    .join(' ');
}

export function legacySearchSnippet(content: string, query: string, radius = 42): string {
  let plain = legacyPlainText(content);
  let hit = textMatches(plain, query).next().value;
  if (!hit) {
    // A link target or formatting marker may only exist in the source.
    hit = textMatches(content, query).next().value;
    if (hit) plain = content;
  }
  if (!hit) return plain.length > radius * 2 ? plain.slice(0, radius * 2) + '…' : plain;
  const start = Math.max(0, hit.start - radius);
  const end = Math.min(plain.length, hit.end + radius);
  return (start ? '…' : '') + plain.slice(start, end) + (end < plain.length ? '…' : '');
}

export function legacyDayExcerpt(document: LegacyDocument): string {
  const lines = document.content.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line || /^\*\*[^*]+\*\*$/.test(line) || /^@/.test(line) || /^---/.test(line)) continue;
    const plain = legacyPlainText(line);
    if (plain) return plain.length > 58 ? `${plain.slice(0, 58)}…` : plain;
  }
  return `${countLegacyTimeBlocks(document.content)} 个时间块`;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSource(a: LegacyRevision, b: LegacyRevision): number {
  return compareText(a.contentHash, b.contentHash) ||
    compareText(a.sourcePath, b.sourcePath) || compareText(a.content, b.content);
}

function mergeRevisions(
  current: LegacyDocument,
  incoming: LegacyDocument
): LegacyDocument {
  const order = current.importedAt - incoming.importedAt ||
    Number(Boolean(current.deletedAt)) - Number(Boolean(incoming.deletedAt)) ||
    (current.deletedAt ?? 0) - (incoming.deletedAt ?? 0) ||
    compareSource(current, incoming);
  const [newer, older] = order >= 0 ? [current, incoming] : [incoming, current];
  // Equal current text does not imply the devices share all older drafts.
  const sameText = older.content === newer.content;
  if (sameText && !older.history.length) return newer;

  const byPath = new Map<string, Map<string, LegacyRevision>>();
  const candidates = [...newer.history, ...older.history];
  if (!sameText) candidates.push(snapshotOf(older));
  for (const revision of candidates) {
    let versions = byPath.get(revision.sourcePath);
    if (!versions) {
      versions = new Map();
      byPath.set(revision.sourcePath, versions);
    }
    const previous = versions.get(revision.content);
    if (!previous || revision.importedAt < previous.importedAt) {
      versions.set(revision.content, revision);
    }
  }
  const history = [...byPath.values()].flatMap(versions => [...versions.values()]).sort(
    (a, b) => a.importedAt - b.importedAt || compareSource(a, b)
  );
  if (history.length === newer.history.length && history.every((item, i) => item === newer.history[i])) {
    return newer;
  }
  return { ...newer, history };
}

export function mergeLegacyDocuments(
  local: LegacyDocument[],
  incoming: LegacyDocument[]
): { documents: LegacyDocument[]; changedLocal: boolean } {
  const merged = new Map(local.map((document) => [document.id, document]));
  let changedLocal = false;
  for (const candidate of incoming) {
    const current = merged.get(candidate.id);
    if (!current) {
      merged.set(candidate.id, candidate);
      changedLocal = true;
      continue;
    }
    const next = mergeRevisions(current, candidate);
    if (next !== current) {
      merged.set(candidate.id, next);
      changedLocal = true;
    }
  }
  return {
    documents: [...merged.values()].sort((a, b) => a.dayKey.localeCompare(b.dayKey)),
    changedLocal
  };
}
