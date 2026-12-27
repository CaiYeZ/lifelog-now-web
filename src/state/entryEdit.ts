import { parseBackupFile } from '../domain/backup';
import { newId } from '../domain/entries';
import type { Entry } from '../domain/types';

const prefix = 'lifelog.entryEdit.v1.';
const editKey = (base: Entry) => prefix + base.dayKey + '.' + newId();

export function startEdit(base: Entry) {
  return {
    key: editKey(base),
    stored: null as string | null,
    base: { ...base, history: [] as Entry['history'] },
    items: base.items.join('\n'),
    note: base.note,
    background: base.background ?? '',
    location: base.location ?? ''
  };
}

export type EntryEdit = ReturnType<typeof startEdit>;

export function pendingEdits(day: string): EntryEdit[] {
  const result: EntryEdit[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix + day + '.')) continue;
      try {
        const stored = localStorage.getItem(key);
        if (!stored) continue;
        const draft = JSON.parse(stored);
        if (draft?.key !== key || draft.base?.dayKey !== day ||
            ![draft.items, draft.note, draft.background, draft.location].every(v => typeof v === 'string')) continue;
        const [base] = parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [draft.base] }).entries;
        if (base.deletedAt === null) result.push({ ...draft, base, stored });
      } catch {
        // One corrupt draft must not hide the others.
      }
    }
  } catch {
    // Editing remains available when site storage is disabled.
  }
  return result;
}

// A resumed draft may also be open in another tab. Never remove its newer text.
export function discardEdit(edit: EntryEdit) {
  if (edit.stored && localStorage.getItem(edit.key) === edit.stored) localStorage.removeItem(edit.key);
}

export function storeEdit(previous: EntryEdit, next: EntryEdit): EntryEdit {
  const stored = localStorage.getItem(previous.key);
  if (stored && stored !== previous.stored) {
    next = { ...next, key: editKey(next.base) };
  }
  const { base } = next;
  if (next.items === base.items.join('\n') && next.note === base.note &&
      next.background === (base.background ?? '') && next.location === (base.location ?? '')) {
    discardEdit(previous);
    return { ...next, stored: null };
  }
  const raw = JSON.stringify({ ...next, stored: undefined });
  localStorage.setItem(next.key, raw);
  return { ...next, stored: raw };
}
