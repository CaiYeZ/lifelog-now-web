import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEntry } from '../domain/entries';
import { discardEdit, pendingEdits, startEdit, storeEdit } from './entryEdit';

const base = createEntry({
  dayKey: '2026-12-25', mode: 'now', items: ['原文'], note: '', background: null, location: null
}, 'test');

beforeEach(() => {
  const storage: Record<string, string> = {};
  vi.stubGlobal('localStorage', Object.assign(storage, {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => { storage[key] = value; },
    removeItem: (key: string) => { delete storage[key]; }
  }));
});

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps separate copies when another tab has changed the resumed edit', () => {
  const edit = startEdit(base);
  const saved = storeEdit(edit, { ...edit, items: '初稿' });
  const [peer] = pendingEdits(base.dayKey);
  const first = storeEdit(saved, { ...saved, items: '第一页' });
  discardEdit(peer);
  const second = storeEdit(peer, { ...peer, items: '第二页' });
  expect(first.key).not.toBe(second.key);
  expect(pendingEdits(base.dayKey).map(item => item.items).sort()).toEqual(['第一页', '第二页'].sort());
  discardEdit(second);
  expect(pendingEdits(base.dayKey).map(item => item.items)).toEqual(['第一页']);
});

it('isolates malformed drafts and removes a draft reverted to its original text', () => {
  const edit = startEdit(base);
  localStorage.setItem(edit.key + '.broken', '{');
  const saved = storeEdit(edit, { ...edit, note: '草稿' });
  expect(pendingEdits(base.dayKey)).toHaveLength(1);
  expect(pendingEdits('2026-12-24')).toHaveLength(0);
  storeEdit(saved, { ...saved, note: '' });
  expect(pendingEdits(base.dayKey)).toHaveLength(0);
});
