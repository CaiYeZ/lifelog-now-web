import { describe, expect, it } from 'vitest';
import {
  normalizeSyncEvery,
  PENDING_SAVES_KEY,
  readPendingSaves,
  SYNC_EVERY_DEFAULT,
  SYNC_EVERY_MAX,
  SYNC_EVERY_MIN,
  syncDue,
  writePendingSaves
} from './syncCadence';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key)
  };
}

describe('automatic sync cadence', () => {
  it('normalizes the frequency to an integer between 1 and 100', () => {
    expect(normalizeSyncEvery(undefined)).toBe(SYNC_EVERY_DEFAULT);
    expect(normalizeSyncEvery(null)).toBe(1);
    expect(normalizeSyncEvery('not-a-number')).toBe(1);
    expect(normalizeSyncEvery(0)).toBe(SYNC_EVERY_MIN);
    expect(normalizeSyncEvery(-4)).toBe(SYNC_EVERY_MIN);
    expect(normalizeSyncEvery(3.6)).toBe(4);
    expect(normalizeSyncEvery(999)).toBe(SYNC_EVERY_MAX);
    expect(normalizeSyncEvery('7')).toBe(7);
  });

  it('triggers once saved records reach the configured frequency', () => {
    expect(syncDue(0, 1)).toBe(false);
    expect(syncDue(1, 1)).toBe(true);
    expect(syncDue(2, 3)).toBe(false);
    expect(syncDue(3, 3)).toBe(true);
    expect(syncDue(9, 5)).toBe(true);
    expect(syncDue(1, 0)).toBe(true);
  });

  it('persists and clears the pending save counter', () => {
    const storage = memoryStorage();
    expect(readPendingSaves(storage)).toBe(0);
    expect(writePendingSaves(storage, 2.9)).toBe(2);
    expect(storage.getItem(PENDING_SAVES_KEY)).toBe('2');
    expect(readPendingSaves(storage)).toBe(2);
    expect(writePendingSaves(storage, 0)).toBe(0);
    expect(storage.getItem(PENDING_SAVES_KEY)).toBeNull();
    expect(writePendingSaves(storage, -3)).toBe(0);
  });

  it('treats legacy dirty data without a counter as due on upgrade', () => {
    expect(readPendingSaves(memoryStorage(), 4)).toBe(4);
    expect(readPendingSaves(memoryStorage({ [PENDING_SAVES_KEY]: '0' }), 4)).toBe(0);
    expect(readPendingSaves(memoryStorage({ [PENDING_SAVES_KEY]: 'corrupt' }), 4)).toBe(4);
  });
});
