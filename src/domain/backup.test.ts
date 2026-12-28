import { describe, expect, it } from 'vitest';
import {
  InvalidBackupError,
  makeBackupFile,
  makeSyncSnapshot,
  parseBackupFile,
  parseSyncSnapshot
} from './backup';
import { createEntry } from './entries';
import { createLegacyDocument } from './legacy';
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
  it.each([
    { rev: 1e100 }, { rev: Number.MAX_SAFE_INTEGER }, { createdAt: 1e100 },
    { updatedAt: 1e100 }, { deletedAt: -1e100 }, { observedAt: 1e100 },
    { offsetMinutes: 0.5 }, { offsetMinutes: 841 },
    { observedAt: 8_640_000_000_000_000, offsetMinutes: -1 }
  ])('rejects invalid numeric fields %j in both formats', patch => {
    const entry = { ...sample(), ...patch };
    expect(() => parseBackupFile(makeBackupFile([entry]))).toThrow(InvalidBackupError);
    expect(() => parseSyncSnapshot(makeSyncSnapshot([entry], 'A'))).toThrow(InvalidBackupError);
  });

  it('validates historical revisions, manuscript dates and file timestamps', () => {
    const entry = sample();
    entry.history.push({ ...snapshotOf(entry), rev: 1e100 });
    expect(() => parseBackupFile(makeBackupFile([entry]))).toThrow(/rev/);
    const doc = createLegacyDocument({ dayKey: entry.dayKey, sourcePath: 'day.md', content: '原稿' });
    expect(() => parseBackupFile(makeBackupFile([], 123, [{ ...doc, importedAt: 1e100 }]))).toThrow(/importedAt/);
    expect(() => parseBackupFile(makeBackupFile([], 1e100))).toThrow(/exportedAt/);
    expect(() => parseSyncSnapshot(makeSyncSnapshot([], 'A', 1e100))).toThrow(/generatedAt/);
  });

  it('keeps v1 defaults, short test timestamps and whole-minute zone boundaries', () => {
    const entries = [-840, 345, 840].map(offsetMinutes => ({ ...sample(), observedAt: 1, offsetMinutes }));
    const backup = { ...makeBackupFile(entries), exportedAt: undefined, legacyDocuments: undefined };
    expect(parseBackupFile(backup).entries.map(row => row.offsetMinutes)).toEqual([-840, 345, 840]);
    expect(parseSyncSnapshot({ ...makeSyncSnapshot(entries, 'A'), generatedAt: undefined }).entries).toHaveLength(3);
  });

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

  it('keeps the backfill flag through backups and sync snapshots', () => {
    const entry = { ...sample(), backfilled: true };
    const fromBackup = parseBackupFile(
      JSON.parse(JSON.stringify(makeBackupFile([entry], 123)))
    ).entries[0];
    const fromSync = parseSyncSnapshot(
      JSON.parse(JSON.stringify(makeSyncSnapshot([entry], 'device-A', 500)))
    ).entries[0];
    expect(fromBackup.backfilled).toBe(true);
    expect(fromSync.backfilled).toBe(true);
    // Older records without the field stay unflagged.
    expect(parseBackupFile(makeBackupFile([sample()])).entries[0].backfilled).toBeUndefined();
  });

  it('round-trips read-only manuscripts and still accepts old backups without them', () => {
    const legacy = createLegacyDocument(
      {
        dayKey: '2026-12-24',
        sourcePath: '2026-12/2026-12-24.md',
        content: '@某地\n\n**次日 00:30 截止**\n\n- [阅读](https://example.com)\n'
      },
      1234
    );
    const backup = makeBackupFile([sample()], 500, [legacy]);
    const parsed = parseBackupFile(JSON.parse(JSON.stringify(backup)));
    expect(parsed.legacyDocuments).toHaveLength(1);
    expect(parsed.legacyDocuments[0].content).toContain('次日 00:30');
    expect(parsed.legacyDocuments[0].contentHash).toBe(legacy.contentHash);
    const older = parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [] });
    expect(older.legacyDocuments).toEqual([]);
  });

  it('preserves the waiting kind and rejects an unknown background kind', () => {
    const waiting = { ...sample(), background: 'AI 生成完成', backgroundKind: 'waiting' as const };
    const parsed = parseBackupFile(JSON.parse(JSON.stringify(makeBackupFile([waiting], 500))));
    expect(parsed.entries[0]).toMatchObject({
      background: 'AI 生成完成',
      backgroundKind: 'waiting'
    });
    expect(() =>
      parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [{ ...waiting, backgroundKind: 'unknown' }] })
    ).toThrow(InvalidBackupError);
  });

  it('round-trips portable preferences and keeps older backups valid without them', () => {
    const preferences = {
      quickItems: ['喝水'],
      commonLinks: [{ id: 'l1', label: '示例', url: 'https://example.com/' }],
      captureTimelineOrder: 'oldest' as const,
      backgroundKind: 'waiting' as const,
      customShoppingPlatforms: ['山姆']
    };
    const parsed = parseBackupFile(JSON.parse(JSON.stringify(makeBackupFile([sample()], 500, [], preferences))));
    expect(parsed.preferences).toEqual(preferences);
    expect(parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [] }).preferences).toBeUndefined();
    expect(() => parseBackupFile({ app: 'lifelog-now', schema: 1, entries: [], preferences: 3 })).toThrow(InvalidBackupError);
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
