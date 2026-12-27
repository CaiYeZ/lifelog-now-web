import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { createEntry } from '../domain/entries';
import { createLegacyDocument } from '../domain/legacy';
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
