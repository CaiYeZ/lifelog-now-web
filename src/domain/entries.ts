import type {
  ActiveBackground,
  Entry,
  LogDraft,
  LogMode,
  NewEntryInput,
  RevisionSnapshot
} from './types';
import { backgroundKindOf } from './types';
import { dayKeyAt } from './time';

export function normalizeSingleLine(value: string, maxLength = 160): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function normalizeItems(items: string[]): string[] {
  return items
    .map((item) => item.replace(/^[-*•]\s+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** One user-visible line is one item. This mirrors the Markdown bullets they already write. */
export function parseItems(text: string): string[] {
  return normalizeItems(text.split(/\r?\n/));
}

export function normalizeNote(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

export function cleanDraft(draft: LogDraft): LogDraft {
  const background = draft.background ? normalizeSingleLine(draft.background) || null : null;
  return {
    mode: draft.mode,
    items: normalizeItems(draft.items),
    note: normalizeNote(draft.note),
    background,
    backgroundKind: background ? backgroundKindOf(draft.backgroundKind) : undefined,
    location: draft.location ? normalizeSingleLine(draft.location, 80) || null : null
  };
}

export function draftIsEmpty(draft: LogDraft): boolean {
  return draft.items.length === 0 && !draft.note && !draft.background;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function snapshotOf(entry: RevisionSnapshot | Entry): RevisionSnapshot {
  return {
    rev: entry.rev,
    updatedAt: entry.updatedAt,
    updatedBy: entry.updatedBy,
    observedAt: entry.observedAt,
    offsetMinutes: entry.offsetMinutes,
    dayKey: entry.dayKey,
    mode: entry.mode,
    items: [...entry.items],
    note: entry.note,
    background: entry.background,
    backgroundKind: entry.backgroundKind,
    location: entry.location,
    deletedAt: entry.deletedAt
  };
}

// One cutoff per local start, even across retries. Older markers lacked entryId.
export function backgroundStopId(active: ActiveBackground): string {
  return 'stop-' + (active.entryId || 'legacy-' + active.since);
}

export function createEntry(input: NewEntryInput, deviceId: string): Entry {
  const now = input.now ?? new Date();
  const observedAt = input.observedAt ?? now.getTime();
  const offsetMinutes = input.offsetMinutes ?? now.getTimezoneOffset();
  const dayKey = input.dayKey ?? dayKeyAt(observedAt, offsetMinutes, 4);
  const draft = cleanDraft({
    mode: input.mode,
    items: input.items,
    note: input.note,
    background: input.background,
    backgroundKind: input.backgroundKind,
    location: input.location
  });
  if (draftIsEmpty(draft)) throw new Error('一条记录至少需要事项、背景状态或感想中的一项。');
  if (!Number.isFinite(observedAt)) throw new Error('记录时刻无效。');
  return {
    id: newId(),
    createdAt: Date.now(),
    history: [],
    rev: 1,
    updatedAt: Date.now(),
    updatedBy: deviceId,
    observedAt,
    offsetMinutes,
    dayKey,
    ...draft,
    ...(input.backfilled ? { backfilled: true } : {}),
    deletedAt: null
  };
}

export function contentEqual(
  a: Pick<
    RevisionSnapshot,
    | 'observedAt'
    | 'offsetMinutes'
    | 'dayKey'
    | 'mode'
    | 'items'
    | 'note'
    | 'background'
    | 'backgroundKind'
    | 'location'
    | 'deletedAt'
  >,
  b: typeof a
): boolean {
  return (
    a.observedAt === b.observedAt &&
    a.offsetMinutes === b.offsetMinutes &&
    a.dayKey === b.dayKey &&
    a.mode === b.mode &&
    a.note === b.note &&
    a.background === b.background &&
    backgroundKindOf(a.backgroundKind) === backgroundKindOf(b.backgroundKind) &&
    a.location === b.location &&
    a.deletedAt === b.deletedAt &&
    a.items.length === b.items.length &&
    a.items.every((item, index) => item === b.items[index])
  );
}

export function containsMode(value: unknown): value is LogMode {
  return value === 'cutoff' || value === 'now' || value === 'start';
}
