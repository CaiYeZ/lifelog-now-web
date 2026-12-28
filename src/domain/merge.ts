import { cleanDraft, contentEqual, normalizeItems, snapshotOf } from './entries';
import type { Entry, LogDraft, RevisionContent, RevisionSnapshot } from './types';

export interface MergeResult {
  entries: Entry[];
  /** True when the local collection gained a new entry or a newer version. */
  changedLocal: boolean;
  changes: RowChanges<Entry>;
  /** Same revision number edited differently on two devices. Both versions are preserved. */
  conflicts: number;
}

export function sameRevision(a: RevisionSnapshot, b: RevisionSnapshot): boolean {
  return a.rev === b.rev && a.updatedAt === b.updatedAt && a.updatedBy === b.updatedBy &&
    a.backgroundKind === b.backgroundKind && contentEqual(a, b);
}

function historyOrder(a: RevisionSnapshot, b: RevisionSnapshot): number {
  return a.rev - b.rev || a.updatedAt - b.updatedAt ||
    (a.updatedBy < b.updatedBy ? -1 : a.updatedBy > b.updatedBy ? 1 : 0);
}

function identicalEntry(a: Entry, b: Entry): boolean {
  if (a.createdAt !== b.createdAt || a.backfilled !== b.backfilled ||
      a.history.length !== b.history.length || !sameRevision(a, b)) {
    return false;
  }
  // Ties, duplicate revisions and unsorted imports still need canonicalisation.
  return a.history.every((revision, i) =>
    (i === 0 || historyOrder(a.history[i - 1], revision) < 0) &&
    sameRevision(revision, b.history[i])
  );
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])])
    );
  }
  return value;
}

/** Stable structural equality for change detection, independent of object key insertion order. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function compareRevisions(a: RevisionSnapshot, b: RevisionSnapshot): number {
  if (a.rev !== b.rev) return a.rev - b.rev;
  // An edit and a deletion racing at the same revision must not erase the edit.
  const aDeleted = a.deletedAt !== null;
  const bDeleted = b.deletedAt !== null;
  if (aDeleted !== bDeleted) return aDeleted ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.updatedBy !== b.updatedBy) return a.updatedBy < b.updatedBy ? -1 : 1;
  const ak = JSON.stringify({ ...snapshotOf(a), rev: 0, updatedAt: 0, updatedBy: '' });
  const bk = JSON.stringify({ ...snapshotOf(b), rev: 0, updatedAt: 0, updatedBy: '' });
  return ak === bk ? 0 : ak < bk ? -1 : 1;
}

function deterministicHistory(history: RevisionSnapshot[]): RevisionSnapshot[] {
  const byKey = new Map<string, RevisionSnapshot>();
  for (const revision of history) {
    const snapshot = snapshotOf(revision);
    byKey.set(JSON.stringify(snapshot), snapshot);
  }
  return [...byKey.values()].sort((a, b) => historyOrder(a, b) || compareRevisions(a, b));
}

/**
 * Merge two versions of the same entry. Revision number is the primary clock; timestamps
 * only break ties. Divergent edits at the same revision keep the loser in `history`.
 * The result is deterministic regardless of which device merges first.
 */
export function mergeEntry(a: Entry, b: Entry): { entry: Entry; conflict: boolean } {
  if (a.id !== b.id) throw new Error('cannot merge different entry ids');
  if (identicalEntry(a, b)) return { entry: a, conflict: false };
  const sameContent = contentEqual(a, b);
  const conflict = a.rev === b.rev && !sameContent;
  const winner = compareRevisions(a, b) >= 0 ? a : b;
  const loser = winner === a ? b : a;
  const history = deterministicHistory([
    ...winner.history,
    ...loser.history,
    ...(sameContent ? [] : [snapshotOf(loser)])
  ]);
  const entry: Entry = {
    ...snapshotOf(winner),
    id: winner.id,
    createdAt: Math.min(a.createdAt, b.createdAt),
    ...(a.backfilled || b.backfilled ? { backfilled: true } : {}),
    history
  };
  return { entry, conflict };
}

interface RowChanges<T> {
  rows: T[];
  added: number;
  updated: number;
}

/** Merge retains untouched objects, so only replacements need a deep comparison. */
export function changedRows<T extends { id: string }>(before: T[], after: T[]): RowChanges<T> {
  const previous = new Map(before.map(row => [row.id, row]));
  const rows: T[] = [];
  let added = 0;
  for (const row of after) {
    const old = previous.get(row.id);
    if (old === row) continue;
    if (!old) added++;
    else if (stableStringify(old) === stableStringify(row)) continue;
    rows.push(row);
  }
  return { rows, added, updated: rows.length - added };
}

export function mergeCollections(local: Entry[], remote: Entry[]): MergeResult {
  const merged = new Map<string, Entry>();
  for (const entry of local) {
    const existing = merged.get(entry.id);
    merged.set(entry.id, existing ? mergeEntry(existing, entry).entry : entry);
  }

  let conflicts = 0;

  for (const remoteEntry of remote) {
    const current = merged.get(remoteEntry.id);
    if (!current) {
      merged.set(remoteEntry.id, remoteEntry);
      continue;
    }
    const result = mergeEntry(current, remoteEntry);
    merged.set(remoteEntry.id, result.entry);
    if (result.conflict) conflicts += 1;
  }

  const entries = [...merged.values()].sort(
    (a, b) => a.observedAt - b.observedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const changes = changedRows(local, entries);
  return { entries, changedLocal: changes.rows.length > 0, changes, conflicts };
}

/** Editing text never changes the original observation time or its time mode. */
export function editEntry(
  current: Entry,
  draft: LogDraft,
  deviceId: string,
  now = Date.now()
): Entry {
  const cleaned = cleanDraft(draft);
  const next: Entry = {
    ...current,
    ...cleaned,
    mode: current.mode,
    rev: current.rev + 1,
    updatedAt: now,
    updatedBy: deviceId
  };
  if (contentEqual(current, next)) return current;
  return {
    ...next,
    history: deterministicHistory([...current.history, snapshotOf(current)])
  };
}

export function deleteEntry(current: Entry, deviceId: string, now = Date.now()): Entry {
  if (current.deletedAt !== null) return current;
  return {
    ...current,
    deletedAt: now,
    rev: current.rev + 1,
    updatedAt: now,
    updatedBy: deviceId,
    history: deterministicHistory([...current.history, snapshotOf(current)])
  };
}

export function restoreEntry(current: Entry, deviceId: string, now = Date.now()): Entry {
  if (current.deletedAt === null) return current;
  return {
    ...current,
    deletedAt: null,
    rev: current.rev + 1,
    updatedAt: now,
    updatedBy: deviceId,
    history: deterministicHistory([...current.history, snapshotOf(current)])
  };
}

export function revisionFromContent(
  content: RevisionContent,
  rev: number,
  updatedAt: number,
  updatedBy: string
): RevisionSnapshot {
  return {
    ...content,
    items: normalizeItems(content.items),
    rev,
    updatedAt,
    updatedBy
  };
}
