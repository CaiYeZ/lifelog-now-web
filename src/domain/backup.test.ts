import { describe, expect, it } from 'vitest';
import {
  InvalidBackupError,
  makeBackupFile,
  makeSyncSnapshot,
  parseBackupFile,
  parseSyncSnapshot
} from './backup';
import { createEntry } from './entries';
import { snapshotOf } from './entries';

function sample() {
  return createEntry(
    {
      now: new Date(2026, 11, 25, 17, 25),
      dayKey: '2026-12-25',
      mode: 'cutoff',
      items: ['拿快递'],
      note: '终于到了',
      background: null,
      location: '株洲'
    },
    'device-A'
  );
}

describe('backup validation', () => {
  it('round-trips a full backup including history', () => {
    const entry = sample();
    entry.history.push({ ...snapshotOf(entry), rev: 1 });
    const backup = makeBackupFile([entry], 123);
    const parsed = parseBackupFile(JSON.parse(JSON.stringify(backup)));
    expect(parsed.entries[0]).toMatchObject({
      id: entry.id,
      items: ['拿快递'],
      note: '终于到了',
      dayKey: '2026-12-25',
      mode: 'cutoff'
    });
    expect(parsed.entries[0].history).toHaveLength(1);
  });

  it('round-trips a sync snapshot', () => {
    const parsed = parseSyncSnapshot(
      JSON.parse(JSON.stringify(makeSyncSnapshot([sample()], 'device-A', 500)))
    );
    expect(parsed.deviceId).toBe('device-A');
    expect(parsed.entries).toHaveLength(1);
  });

  it.each([
    ['wrong app', { app: 'other', schema: 1, entries: [] }],
    ['wrong schema', { app: 'lifelog-now', schema: 2, entries: [] }],
    ['missing entries', { app: 'lifelog-now', schema: 1 }],
    ['entry not object', { app: 'lifelog-now', schema: 1, entries: [3] }]
  ])('rejects %s', (_name, value) => {
    expect(() => parseBackupFile(value)).toThrow(InvalidBackupError);
  });

  it('rejects a fabricated mode, invalid date, or malformed history', () => {
    const entry = sample();
    const badMode = { ...entry, mode: 'estimate' };
    const badDay = { ...entry, dayKey: '2026-02-31' };
    const badHistory = { ...entry, history: 'oops' };
    for (const bad of [badMode, badDay, badHistory]) {
      expect(() => parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [bad] })).toThrow(
        InvalidBackupError
      );
    }
  });
});
