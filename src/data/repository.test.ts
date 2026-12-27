import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEntry } from '../domain/entries';
import { createLegacyDocument, planLegacyImport } from '../domain/legacy';
import { LifeLogRepository } from './repository';

  it('merges a stale snapshot with a newer edit and an addition from another tab', async () => {
    const name = 'lifelog-tabs-' + crypto.randomUUID();
    const repo = await LifeLogRepository.open(name);
    opened.push(repo);
    const peer = await LifeLogRepository.open(name);
    const original = make('第一版');
    const added = make('另一页新增');
    const cloud = make('云端新增');
    await peer.putMany([{ ...original, rev: 2, items: ['第二版'] }, added]);
    peer.close();
    const result = await repo.mergeSnapshot([original, cloud], []);
    expect(result.entries).toHaveLength(3);
    expect((await repo.get(original.id))?.items).toEqual(['第二版']);
    expect(await repo.get(added.id)).toEqual(added);
    expect(await repo.get(cloud.id)).toEqual(cloud);
  });

const opened: LifeLogRepository[] = [];

afterEach(async () => {
  for (const repo of opened.splice(0)) await repo.destroy();
});

function make(text: string) {
  return createEntry(
    {
      now: new Date(2026, 11, 25, 17, 25),
      dayKey: '2026-12-25',
      mode: 'cutoff',
      items: [text],
      note: '',
      background: null,
      location: null
    },
    'repo-test'
  );
}

describe('IndexedDB repository', () => {
  it('commits only one cutoff for concurrent stops and never recreates a deleted cutoff', async () => {
    const name = 'stop-' + crypto.randomUUID();
    const repo = await LifeLogRepository.open(name);
    opened.push(repo);
    const peer = await LifeLogRepository.open(name);
    const source = { ...make('开始'), mode: 'now' as const, background: '音乐' };
    const marker = { label: '音乐', kind: 'media' as const, entryId: source.id,
      since: source.observedAt, offsetMinutes: source.offsetMinutes };
    try {
      await repo.put(source);
      const at = { observedAt: Date.parse('2026-12-26T03:59:59+08:00'), offsetMinutes: -480, dayKey: '2026-12-25' };
      const stop = (db: LifeLogRepository) => db.finishBackground(marker, at, 'device');
      const results = await Promise.all([stop(repo), stop(peer)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const cutoff = results.find(row => row !== null)!;
      expect(cutoff).toMatchObject(at);
      expect(cutoff.items).toEqual(['结束背景播放：音乐']);
      const deleted = await peer.deleteIfCurrent(cutoff, 'device');
      expect(await stop(repo)).toBeNull();
      expect(await repo.get(cutoff.id)).toEqual(deleted);
      expect(await repo.all()).toHaveLength(2);
    } finally {
      peer.close();
    }
  });

  it('checks the source revision in the stop transaction after edits or deletion', async () => {
    const repo = await LifeLogRepository.open('source-' + crypto.randomUUID());
    opened.push(repo);
    for (const deleted of [true, false]) {
      const source = { ...make('开始'), mode: 'now' as const, background: '原文' };
      const marker = { label: '原文', entryId: source.id, kind: 'media' as const,
        since: source.observedAt, offsetMinutes: source.offsetMinutes };
      await repo.put(source);
      if (deleted) await repo.deleteIfCurrent(source, 'peer');
      else await repo.editIfCurrent(source, { ...source, background: '新标题' }, 'peer');
      const cutoff = await repo.finishBackground(marker, { ...source, observedAt: source.observedAt + 1000 }, 'device');
      if (deleted) expect(cutoff).toBeNull();
      else expect(cutoff?.items).toEqual(['结束背景播放：新标题']);
    }
  });

  it('rejects an outdated update even when the preview counts still match', async () => {
    const repo = await LifeLogRepository.open('preview-update-' + crypto.randomUUID());
    opened.push(repo);
    const file = { dayKey: '2026-12-25', sourcePath: '2026-12-25.md', content: '预览文字' };
    const original = createLegacyDocument({ ...file, content: '原版' }, 100);
    await repo.putManyLegacyDocuments([original]);
    const expected = planLegacyImport([original], [file]).base;
    const remote = createLegacyDocument({ ...file, content: '同步版本' }, 200);
    await repo.mergeSnapshot([], [remote]);
    const merged = await repo.allLegacyDocuments();
    expect(await repo.importLegacyIfCurrent([file], expected)).toBeNull();
    expect(await repo.allLegacyDocuments()).toEqual(merged);
    const updatedPreview = planLegacyImport(merged, [file]);
    const deleted = await repo.deleteLegacyIfCurrent(merged[0]);
    expect(await repo.importLegacyIfCurrent([file], updatedPreview.base)).toBeNull();
    expect(await repo.allLegacyDocuments()).toEqual(deleted);
  });

  it('serializes import against peer writes and compares eligible dates, not just totals', async () => {
    const name = 'preview-days-' + crypto.randomUUID();
    const repo = await LifeLogRepository.open(name);
    opened.push(repo);
    const peer = await LifeLogRepository.open(name);
    const entry = make('另一页保存的记录');
    const files = [entry.dayKey, '2026-12-24'].map(dayKey => ({
      dayKey, sourcePath: dayKey + '.md', content: dayKey
    }));
    const expected = planLegacyImport([], files, 100, ['2026-12-24']).base;
    try {
      const [, plan] = await Promise.all([peer.put(entry), repo.importLegacyIfCurrent(files, expected)]);
      expect(plan).toBeNull();
      expect(await repo.allLegacyDocuments()).toEqual([]);
      expect(await repo.get(entry.id)).toEqual(entry);
      const revised = planLegacyImport([], files, 200, [entry.dayKey]);
      const accepted = await repo.importLegacyIfCurrent(files, revised.base);
      expect(accepted?.additions.map(doc => doc.dayKey)).toEqual(['2026-12-24']);
      expect(accepted?.skippedRecorded).toEqual([files[0]]);
    } finally {
      peer.close();
    }
  });

  it('serializes edits and deletion, preserves history and ignores repeated deletion', async () => {
    const repo = await LifeLogRepository.open('delete-' + crypto.randomUUID());
    opened.push(repo);
    const base = make('原文');
    await repo.put(base);
    const results = await Promise.allSettled([
      repo.editIfCurrent(base, make('新版本'), 'peer'),
      repo.deleteIfCurrent(base, 'local')
    ]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    const newer = (await repo.get(base.id))!;
    expect(newer.items).toEqual(['新版本']);
    expect(newer.deletedAt).toBeNull();
    const deleted = await repo.deleteIfCurrent(newer, 'local');
    expect(deleted?.history.map(row => row.items)).toEqual([['原文'], ['新版本']]);
    expect(deleted?.deletedAt).toEqual(expect.any(Number));
    expect(await repo.deleteIfCurrent(newer, 'peer')).toBeNull();
    expect(await repo.get(base.id)).toEqual(deleted);
  });

  it('rejects stale manuscript deletion after a snapshot merge', async () => {
    const repo = await LifeLogRepository.open('legacy-delete-' + crypto.randomUUID());
    opened.push(repo);
    const base = createLegacyDocument({
      dayKey: '2026-12-24', sourcePath: '2026-12-24.md', content: '原稿'
    });
    await repo.putManyLegacyDocuments([base]);
    const newer = createLegacyDocument({
      dayKey: base.dayKey, sourcePath: base.sourcePath, content: '更新后的原稿'
    });
    await repo.mergeSnapshot([], [{ ...newer, importedAt: base.importedAt + 1 }]);
    await expect(repo.deleteLegacyIfCurrent(base)).rejects.toThrow('原稿已更新');
    const [current] = await repo.allLegacyDocuments();
    expect(current.content).toBe(newer.content);
    const deleted = await repo.deleteLegacyIfCurrent(current);
    expect(deleted?.[0].deletedAt).toEqual(expect.any(Number));
    expect(deleted?.[0].history).toEqual(current.history);
    expect(await repo.deleteLegacyIfCurrent(current)).toBeNull();
  });

  it('rejects a stale draft after a Drive merge, including equal revision numbers', async () => {
    const repo = await LifeLogRepository.open('sync-edit-' + crypto.randomUUID());
    opened.push(repo);
    const original = make('打开编辑');
    await repo.put(original);
    const remote = { ...original, updatedBy: 'remote', updatedAt: original.updatedAt + 1, items: ['同步更新'] };
    await repo.mergeSnapshot([remote], []);
    const merged = await repo.get(original.id);
    expect(merged?.items).toEqual(remote.items);
    await expect(repo.editIfCurrent(original, make('旧草稿'), 'local')).rejects.toThrow('已更新');
    expect(await repo.get(original.id)).toEqual(merged);
  });

  it('serializes simultaneous edits without Web Locks and refuses tombstones', async () => {
    const repo = await LifeLogRepository.open('race-' + crypto.randomUUID());
    opened.push(repo);
    const original = make('初始');
    await repo.put(original);
    const results = await Promise.allSettled([
      repo.editIfCurrent(original, make('先保存'), 'one'),
      repo.editIfCurrent(original, make('后保存'), 'two')
    ]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    const saved = (await repo.get(original.id))!;
    expect(saved.items).toEqual(['先保存']);
    expect(saved.history).toHaveLength(1);
    await repo.put({ ...saved, deletedAt: Date.now() });
    await expect(repo.editIfCurrent(saved, make('旧草稿'), 'two')).rejects.toThrow('已删除');
  });

  it('rolls back queued entries when a manuscript cannot be cloned', async () => {
    const repo = await LifeLogRepository.open('lifelog-rollback-' + crypto.randomUUID());
    opened.push(repo);
    const manuscript = createLegacyDocument({
      dayKey: '2026-12-24', sourcePath: '2026-12-24.md', content: '原稿'
    });
    const invalid = { ...manuscript, uncloneable: () => undefined };
    await expect(repo.mergeSnapshot([make('不应写入')], [invalid])).rejects.toMatchObject({
      name: 'DataCloneError'
    });
    expect(await repo.all()).toEqual([]);
    expect(await repo.allLegacyDocuments()).toEqual([]);
  });

  it('writes only changed rows across both stores and skips repeated imports', async () => {
    const repo = await LifeLogRepository.open('lifelog-delta-' + crypto.randomUUID());
    opened.push(repo);
    const unchanged = make('保留');
    const original = make('旧稿');
    const added = make('新增');
    const edited = { ...original, rev: 2, items: ['新稿'] };
    const manuscript = createLegacyDocument({
      dayKey: '2026-12-24', sourcePath: '2026-12-24.md', content: '原稿'
    });
    await repo.putMany([unchanged, original]);
    const put = vi.spyOn(IDBObjectStore.prototype, 'put');
    try {
      const result = await repo.mergeSnapshot([unchanged, edited, added, added], [manuscript]);
      expect(result.summary).toEqual({
        added: 1, updated: 1, conflicts: 0, legacyAdded: 1, legacyUpdated: 0
      });
      expect(put).toHaveBeenCalledTimes(3);
      put.mockClear();
      const repeat = await repo.mergeSnapshot(result.entries, result.legacyDocuments);
      expect(repeat.changed).toBe(false);
      expect(put).not.toHaveBeenCalled();
    } finally {
      put.mockRestore();
    }
  });

  it('saves records locally and reads them back after reopening', async () => {
    const name = `lifelog-test-${Date.now()}-${Math.random()}`;
    const first = await LifeLogRepository.open(name);
    opened.push(first);
    const entry = make('离线瞬间');
    await first.put(entry);
    first.close();

    const reopened = await LifeLogRepository.open(name);
    const all = await reopened.all();
    expect(all).toHaveLength(1);
    expect(all[0].items).toEqual(['离线瞬间']);
    expect(all[0].observedAt).toBe(entry.observedAt);
    expect(all[0].history).toEqual([]);
  });

  it('stores updated revisions in place rather than creating duplicate rows', async () => {
    const repo = await LifeLogRepository.open(`lifelog-test-${Date.now()}`);
    opened.push(repo);
    const original = make('第一版');
    await repo.put(original);
    const changed = { ...original, rev: 2, items: ['第二版'], history: [original] };
    await repo.putMany([changed]);
    const all = await repo.all();
    expect(all).toHaveLength(1);
    expect(all[0].rev).toBe(2);
    expect(all[0].items).toEqual(['第二版']);
    expect(all[0].history).toHaveLength(1);
  });

  it('keeps read-only manuscripts in their own store across reopening', async () => {
    const name = `lifelog-legacy-test-${Date.now()}`;
    const repo = await LifeLogRepository.open(name);
    opened.push(repo);
    const document = createLegacyDocument(
      { dayKey: '2026-12-24', sourcePath: '2026-12-24.md', content: '**时间不详**\n\n- 原稿' },
      1234
    );
    await repo.putManyLegacyDocuments([document]);
    const all = await repo.allLegacyDocuments();
    expect(all).toHaveLength(1);
    expect(all[0].content).toContain('时间不详');
    expect(await repo.all()).toEqual([]);
  });
});

it('only inserts a shared draft once and never replaces its saved revision', async () => {
  const name = 'composer-' + crypto.randomUUID();
  const first = await LifeLogRepository.open(name);
  const second = await LifeLogRepository.open(name);
  opened.push(first);
  try {
    const entry = make('共同草稿');
    const results = await Promise.allSettled([first.insertEntry(entry), second.insertEntry(entry)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const updated = { ...entry, rev: 2, items: ['保存后修改'] };
    await first.put(updated);
    await expect(second.insertEntry(entry)).rejects.toThrow('已经保存');
    expect(await first.all()).toEqual([updated]);
  } finally {
    second.close();
  }
});
