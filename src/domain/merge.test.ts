import { describe, expect, it } from 'vitest';
import { createEntry } from './entries';
import { deleteEntry, editEntry, mergeCollections, mergeEntry, restoreEntry } from './merge';
import type { Entry, LogDraft } from './types';

const baseDraft: LogDraft = {
  mode: 'cutoff',
  items: ['看剧'],
  note: '原来的感想',
  background: null,
  location: '株洲'
};

function seed(id = 'shared'): Entry {
  return {
    ...createEntry({ ...baseDraft, now: new Date(2026, 11, 25, 17, 25), dayKey: '2026-12-25' }, 'A'),
    id
  };
}

describe('local revision model', () => {
  it('reuses an unchanged entry but merges any differences in its history', () => {
    const entry = editEntry(seed(), { ...baseDraft, note: '现稿' }, 'A', 2000);
    const copy = JSON.parse(JSON.stringify(entry));
    expect(mergeCollections([entry], [copy]).entries[0]).toBe(entry);
    copy.history[0].note = '另一台设备的旧稿';
    const merged = mergeCollections([entry], [copy]);
    expect(merged.entries[0].history).toHaveLength(2);
    expect(merged.changes.updated).toBe(1);
    expect(mergeCollections([copy], [entry]).entries).toEqual(merged.entries);
    expect(mergeCollections(merged.entries, [copy]).changedLocal).toBe(false);
  });

  it('deduplicates equivalent history with different property order', () => {
    const entry = editEntry(seed(), { ...baseDraft, note: '新稿' }, 'A', 2000);
    const copy = structuredClone(entry);
    const { note, ...rest } = copy.history[0];
    copy.history[0] = { note, ...rest };
    copy.history.push(entry.history[0]);
    expect(mergeEntry(entry, copy).entry.history).toHaveLength(1);
  });

  it('increments revision and keeps the original observation as history', () => {
    const original = seed();
    const edited = editEntry(original, { ...baseDraft, items: ['改后的剧'] }, 'A', 2000);
    expect(edited.rev).toBe(2);
    expect(edited.observedAt).toBe(original.observedAt);
    expect(edited.updatedAt).toBe(2000);
    expect(edited.history).toHaveLength(1);
    expect(edited.history[0].items).toEqual(['看剧']);
  });

  it('does not create a revision when nothing changed', () => {
    const original = seed();
    expect(editEntry(original, baseDraft, 'A', 2000)).toBe(original);
  });

  it('keeps deleted records as tombstones and can restore them with history', () => {
    const original = seed();
    const deleted = deleteEntry(original, 'A', 2000);
    expect(deleted.deletedAt).toBe(2000);
    expect(deleted.rev).toBe(2);
    const restored = restoreEntry(deleted, 'A', 3000);
    expect(restored.deletedAt).toBeNull();
    expect(restored.rev).toBe(3);
    expect(restored.history.length).toBe(2);
  });

  it('keeps the backfill flag through text edits and merges without rewriting time', () => {
    const original: Entry = { ...seed(), backfilled: true };
    const edited = editEntry(original, { ...baseDraft, items: ['补记的文字改过'] }, 'A', 2000);
    expect(edited.backfilled).toBe(true);
    expect(edited.observedAt).toBe(original.observedAt);
    expect(edited.dayKey).toBe(original.dayKey);
    const remoteWithoutFlag = structuredClone(original);
    delete remoteWithoutFlag.backfilled;
    expect(mergeEntry(original, remoteWithoutFlag).entry.backfilled).toBe(true);
    expect(mergeEntry(remoteWithoutFlag, original).entry.backfilled).toBe(true);
    expect(mergeEntry(edited, remoteWithoutFlag).entry.backfilled).toBe(true);
  });
});

describe('multi-device merge', () => {
  it('a newer revision wins over an older remote copy', () => {
    const original = seed();
    const remote = structuredClone(original);
    const local = editEntry(original, { ...baseDraft, items: ['本机更新'] }, 'A', 2000);
    const merged = mergeCollections([local], [remote]);
    expect(merged.changedLocal).toBe(false);
    expect(merged.entries[0].items).toEqual(['本机更新']);
    expect(merged.conflicts).toBe(0);
  });

  it('pulls a newer remote revision into an older local collection', () => {
    const original = seed();
    const remote = editEntry(structuredClone(original), { ...baseDraft, items: ['另一台设备更新'] }, 'B', 2000);
    const merged = mergeCollections([original], [remote]);
    expect(merged.changedLocal).toBe(true);
    expect(merged.entries[0].items).toEqual(['另一台设备更新']);
    expect(merged.entries[0].rev).toBe(2);
  });

  it('preserves both edits when two devices produce the same revision and converges', () => {
    const original = seed();
    const onA = editEntry(original, { ...baseDraft, items: ['A 的改法'] }, 'A', 2000);
    const onB = editEntry(original, { ...baseDraft, items: ['B 的改法'] }, 'B', 2000);
    const ab = mergeEntry(onA, onB);
    const ba = mergeEntry(onB, onA);
    expect(ab.conflict).toBe(true);
    expect(JSON.stringify(ab.entry)).toBe(JSON.stringify(ba.entry));
    const texts = [ab.entry.items.join(''), ...ab.entry.history.flatMap((revision) => revision.items)];
    expect(texts).toContain('A 的改法');
    expect(texts).toContain('B 的改法');
    // Merging again is idempotent: no endless growth of history.
    const again = mergeCollections([onA], [onB, onB]);
    const twice = mergeCollections(again.entries, [ab.entry]);
    expect(twice.entries[0].history.length).toBe(ab.entry.history.length);
  });

  it('prefers an edit over a simultaneous deletion at the same revision', () => {
    const original = seed();
    const removed = deleteEntry(original, 'A', 9000);
    const edited = editEntry(original, { ...baseDraft, items: ['别丢我'] }, 'B', 1000);
    const result = mergeEntry(removed, edited);
    expect(result.conflict).toBe(true);
    expect(result.entry.deletedAt).toBeNull();
    expect(result.entry.items).toEqual(['别丢我']);
    expect(result.entry.history.some((revision) => revision.deletedAt !== null)).toBe(true);
  });

  it('an explicit later deletion wins', () => {
    const original = seed();
    const edited = editEntry(original, { ...baseDraft, items: ['更新'] }, 'A', 2000);
    // B had seen the edited revision first (rev 3), so this is an explicit later deletion,
    // not a simultaneous edit/delete conflict at rev 2.
    const removed = deleteEntry(edited, 'B', 3000);
    const result = mergeEntry(edited, removed);
    expect(result.entry.deletedAt).toBe(3000);
    expect(result.entry.rev).toBe(3);
  });

  it('merges a new entry arriving from another device', () => {
    const local = seed('local');
    const remote = seed('remote');
    const merged = mergeCollections([local], [remote]);
    expect(merged.entries).toHaveLength(2);
    expect(merged.changedLocal).toBe(true);
  });
});
