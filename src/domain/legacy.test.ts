import { describe, expect, it } from 'vitest';
import {
  countLegacyTimeBlocks,
  legacyContentHash,
  legacySearchSnippet,
  mergeLegacyDocuments,
  parseLegacyBlocks,
  planLegacyImport
} from './legacy';

const SAMPLE = '@某地\n\n**08:00 截止**\n\n- 买@[商品](https://example.com)\n\n> 原文保留\n';

describe('read-only legacy manuscripts', () => {
  it('keeps the original hit in snippets after case expansion and inside hidden link targets', () => {
    expect(legacySearchSnippet('İ'.repeat(100) + '北京散步', '北京', 1)).toBe('…İ北京散…');
    expect(legacySearchSnippet(SAMPLE, 'EXAMPLE.COM')).toContain('example.com');
  });

  it('unites different histories even when both devices have the same current text', () => {
    const file = { dayKey: '2026-12-24', sourcePath: '2026-12-24.md', content: SAMPLE };
    function branch(content: string) {
      const first = planLegacyImport([], [{ ...file, content }], 100);
      return planLegacyImport(first.next, [file], 200).next;
    }
    const a = branch('甲');
    const b = branch('乙');
    const result = mergeLegacyDocuments(a, b);
    expect(result.changedLocal).toBe(true);
    expect(result.documents[0].history.map(row => row.content).sort()).toEqual(['乙', '甲']);
    expect(mergeLegacyDocuments(b, a).documents).toEqual(result.documents);
    expect(mergeLegacyDocuments(result.documents, b).changedLocal).toBe(false);
  });

  it('plans additions idempotently and keeps the previous revision when source text changes', () => {
    const first = planLegacyImport([], [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: SAMPLE.replace(/\n/g, '\r\n') }
    ], 100);
    expect(first.additions).toHaveLength(1);
    expect(first.additions[0].content).toContain('\n');
    expect(first.additions[0].content).not.toContain('\r');

    const repeated = planLegacyImport(first.next, [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: SAMPLE }
    ], 200);
    expect(repeated.additions).toHaveLength(0);
    expect(repeated.updates).toHaveLength(0);
    expect(repeated.unchanged).toHaveLength(1);

    const changed = planLegacyImport(first.next, [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: `${SAMPLE}\n> 后来补充\n` }
    ], 300);
    expect(changed.updates).toHaveLength(1);
    expect(changed.updates[0].history[0].contentHash).toBe(legacyContentHash(SAMPLE));
  });

  it('counts every time-block heading without guessing its meaning', () => {
    expect(countLegacyTimeBlocks(SAMPLE)).toBe(1);
    expect(countLegacyTimeBlocks('**2026-12-24 14:20 补记**\n\n**时间不详**\n\n**12:30–12:50**')).toBe(3);
  });

  it('keeps leading @ links and unfinished markup in paragraphs before a location', () => {
    const link = '@[附件](assets/a.pdf)';
    expect(parseLegacyBlocks([link, '', '前言', '@[未完成', '@某地'].join('\n'))).toEqual([
      { type: 'paragraph', lines: [link] },
      { type: 'paragraph', lines: ['前言', '@[未完成'] },
      { type: 'location', text: '某地' }
    ]);
  });

  it('keeps unknown blocks round-trippable as text while grouping familiar Markdown', () => {
    const blocks = parseLegacyBlocks(`${SAMPLE}\n**次日 00:30 截止**\n\n---\n\n后续原文\n`);
    expect(blocks.map((block) => block.type)).toEqual([
      'location', 'heading', 'list', 'quote', 'heading', 'rule', 'paragraph'
    ]);
    expect(blocks[4]).toEqual({ type: 'heading', text: '次日 00:30 截止' });
  });

  it('imports only dates without new records and leaves any existing old manuscript untouched', () => {
    const existing = planLegacyImport([], [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: SAMPLE }
    ], 100).next;
    const plan = planLegacyImport(existing, [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: `${SAMPLE}\n> 新变化\n` },
      { dayKey: '2026-12-25', sourcePath: '2026-12/2026-12-25.md', content: '**10:00 截止**\n\n- 空白日原稿' }
    ], 200, ['2026-12-24']);
    expect(plan.additions.map((document) => document.dayKey)).toEqual(['2026-12-25']);
    expect(plan.updates).toEqual([]);
    expect(plan.unchanged).toEqual([]);
    expect(plan.skippedRecorded.map((file) => file.dayKey)).toEqual(['2026-12-24']);
    expect(plan.next.find((document) => document.dayKey === '2026-12-24')?.content).toBe(existing[0].content);
  });

  it('keeps a deletion tombstone across sync and restores the manuscript only by a newer import', () => {
    const original = planLegacyImport([], [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: SAMPLE }
    ], 100).next[0];
    const deleted = { ...original, deletedAt: 1000, importedAt: 1000 };
    const synced = mergeLegacyDocuments([deleted], [original]);
    expect(synced.documents[0].deletedAt).toBe(1000);
    const newerSame = { ...original, importedAt: 500 };
    expect(mergeLegacyDocuments([newerSame], [original]).documents[0].importedAt).toBe(500);
    const restored = planLegacyImport(synced.documents, [
      { dayKey: '2026-12-24', sourcePath: '2026-12/2026-12-24.md', content: SAMPLE }
    ], 2000);
    expect(restored.updates).toHaveLength(1);
    expect(restored.updates[0]).toMatchObject({ deletedAt: null, importedAt: 2000 });
  });
});
