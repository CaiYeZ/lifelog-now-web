import { describe, expect, it } from 'vitest';
import { createEntry } from './entries';
import { editEntry } from './merge';
import { generateMarkdownFiles, renderDailyMarkdown, renderEntryMarkdown, sortEntries, upsertSorted } from './markdown';
import type { Entry, NewEntryInput } from './types';

function make(input: Partial<NewEntryInput>, id = 'x'): Entry {
  const entry = createEntry(
    {
      mode: 'cutoff',
      items: ['事项'],
      note: '',
      background: null,
      location: null,
      now: new Date(2026, 11, 25, 17, 25, 0),
      dayKey: '2026-12-24',
      ...input
    },
    'test-device'
  );
  return { ...entry, id, createdAt: entry.createdAt };
}

describe('Typora Markdown projection', () => {
  it('matches full sorting for incremental saves, ties and time edits', () => {
    const first = make({}, 'a');
    const other = { ...first, id: 'b' };
    const rows = upsertSorted([other], first);
    expect(rows).toEqual([first, other]);
    const edited = { ...first, observedAt: first.observedAt + 60_000 };
    expect(upsertSorted(rows, edited)).toEqual(sortEntries([edited, other]));
    expect(rows).toEqual([first, other]);
  });

  it('keeps the familiar cutoff heading, bullets and interleaved quote', () => {
    const entry = make({
      observedAt: new Date(2026, 11, 25, 17, 25, 0).getTime(),
      mode: 'cutoff',
      items: ['睡觉', '吃午饭(卤肉饭)'],
      note: '今天终于拿快递了！\n\n晚上再去。',
      location: '株洲'
    });
    const markdown = renderDailyMarkdown([entry], '2026-12-24');
    expect(markdown).toContain('@株洲\n\n**17:25 截止**\n\n- 睡觉\n- 吃午饭(卤肉饭)');
    expect(markdown).toContain('> 今天终于拿快递了！\n>\n> 晚上再去。');
    expect(markdown.endsWith('\n')).toBe(true);
  });

  it('renders all three exact observation modes and a background snapshot', () => {
    expect(renderEntryMarkdown(make({ mode: 'now', background: '看剧', items: ['制作mod'] }))).toContain(
      '**17:25 此刻**\n\n- 制作mod\n- 背景播放：看剧'
    );
    expect(renderEntryMarkdown(make({ mode: 'start', items: ['开始写作业'] }))).toContain(
      '**17:25 开始**'
    );
    expect(renderEntryMarkdown(make({ items: ['做完了'] }))).toContain('**17:25 截止**');
  });

  it('renders an active wait separately from media background and keeps it out of durations', () => {
    const waiting = make({
      mode: 'now',
      items: ['看剧'],
      background: 'AI 生成完成',
      backgroundKind: 'waiting'
    });
    expect(renderEntryMarkdown(waiting)).toContain('- 看剧\n- 正在等待：AI 生成完成');
    expect(renderEntryMarkdown(waiting)).not.toContain('背景播放');
    expect(renderEntryMarkdown(waiting)).not.toMatch(/\d+\s*(分钟|小时)/);
  });

  it('never invents a duration, end time or approximate interval', () => {
    const a = make({ observedAt: new Date(2026, 11, 25, 17, 25).getTime(), items: ['看剧'] }, 'a');
    const b = make({ observedAt: new Date(2026, 11, 25, 18, 31).getTime(), items: ['拿快递'] }, 'b');
    const output = renderDailyMarkdown([a, b], '2026-12-24');
    expect(output).not.toMatch(/\d+\s*(分钟|小时|分钟钟|min)/);
    expect(output).not.toContain('–');
    expect(output).not.toContain('估计');
    expect(output).toContain('**17:25 截止**');
    expect(output).toContain('**18:31 截止**');
  });

  it('prints a changed location before the entry where it changed', () => {
    const first = make({ location: '株洲', items: ['A'] }, 'a');
    const second = make({ location: '株洲', items: ['B'] }, 'b');
    const third = make({ location: '长沙', items: ['C'] }, 'c');
    const output = renderDailyMarkdown([first, second, third], '2026-12-24');
    expect(output.match(/@株洲/g)).toHaveLength(1);
    expect(output).toContain('@长沙\n\n**17:25 截止**\n\n- C');
  });

  it('sorts by actual recorded clock and leaves tombstones out', () => {
    const late = make({ observedAt: new Date(2026, 11, 25, 18, 31).getTime(), items: ['后'] }, 'late');
    const early = make({ observedAt: new Date(2026, 11, 25, 8, 0).getTime(), items: ['前'] }, 'early');
    const removed = { ...make({ items: ['删掉'] }, 'gone'), deletedAt: 1 };
    const output = renderDailyMarkdown([late, removed, early], '2026-12-24');
    expect(output.indexOf('- 前')).toBeLessThan(output.indexOf('- 后'));
    expect(output).not.toContain('删掉');
  });

  it('editing text does not change the time printed in Markdown', () => {
    const original = make({
      observedAt: new Date(2026, 11, 25, 17, 25).getTime(),
      mode: 'cutoff',
      items: ['原稿']
    }, 'a');
    const edited = editEntry(original, {
      mode: 'start',
      items: ['改过的事实'],
      note: '补一句想法',
      background: null,
      location: null
    }, 'device', 123456);
    expect(edited.rev).toBe(2);
    expect(edited.mode).toBe('cutoff');
    expect(edited.observedAt).toBe(original.observedAt);
    expect(renderEntryMarkdown(edited)).toContain('**17:25 截止**\n\n- 改过的事实');
    expect(renderEntryMarkdown(edited)).not.toContain('开始');
  });

  it('groups entries by their stored logical day', () => {
    const yesterday = make({ dayKey: '2026-12-24', items: ['昨夜'] }, 'a');
    const today = make({ dayKey: '2026-12-25', items: ['今天'] }, 'b');
    const deleted = { ...today, id: 'removed', dayKey: '2026-12-26', deletedAt: 1 };
    const second = { ...yesterday, id: 'c', observedAt: yesterday.observedAt + 1, items: ['第二条'] };
    const entries = [today, second, deleted, yesterday];
    const files = generateMarkdownFiles(entries);
    for (const file of files) {
      expect(file.content).toBe(renderDailyMarkdown(entries, file.dayKey));
    }
    expect(files.map((file) => file.filename)).toEqual(['2026-12-24.md', '2026-12-25.md']);
  });
});
