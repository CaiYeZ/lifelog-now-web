import { describe, expect, it } from 'vitest';
import { compareRevision } from './revisionDiff';

const old = {
  items: ['睡觉', '吃午饭(卤肉饭)'],
  note: '第一行\n第二行',
  background: '看剧',
  backgroundKind: 'media' as const,
  location: '株洲'
};

describe('history revision comparison', () => {
  it('reports added and removed item lines and note lines', () => {
    const diff = compareRevision(old, {
      ...old,
      items: ['睡觉', '吃午饭(牛肉饭)'],
      note: '第一行\n改过的第二行'
    });
    expect(diff.hasChanges).toBe(true);
    expect(diff.itemLines).toContainEqual({ kind: 'removed', text: '吃午饭(卤肉饭)' });
    expect(diff.itemLines).toContainEqual({ kind: 'added', text: '吃午饭(牛肉饭)' });
    expect(diff.noteLines).toContainEqual({ kind: 'removed', text: '第二行' });
    expect(diff.noteLines).toContainEqual({ kind: 'added', text: '改过的第二行' });
  });

  it('reports background kind changes and location changes separately', () => {
    const diff = compareRevision(old, {
      ...old,
      background: 'AI 生成完成',
      backgroundKind: 'waiting',
      location: '长沙'
    });
    expect(diff.backgroundChanged).toBe(true);
    expect(diff.backgroundBefore).toBe('背景播放：看剧');
    expect(diff.backgroundAfter).toBe('正在等待：AI 生成完成');
    expect(diff.locationChanged).toBe(true);
    expect(diff.itemLines).toEqual([]);
    expect(diff.noteLines).toEqual([]);
  });

  it('says there are no changes when content is identical', () => {
    expect(compareRevision(old, { ...old }).hasChanges).toBe(false);
  });
});
