import { describe, expect, it } from 'vitest';
import { createEntry } from './entries';
import { createLegacyDocument } from './legacy';
import { searchReview } from './reviewSearch';

describe('review search', () => {
  const dayKey = '2026-12-25';
  const yesterday = '2026-12-24';
  const first = createEntry({
    dayKey, mode: 'now', items: ['LifeLog--记录'], note: '随笔',
    background: null, location: '长沙', now: new Date()
  }, 'test');
  const last = { ...first, id: 'last', items: [], background: 'LifeLog–记录' };
  const older = { ...first, id: 'old', dayKey: yesterday };
  const doc = createLegacyDocument({ dayKey, content: 'LIFELOG--记录', sourcePath: 'old.md' });
  const days = [dayKey, yesterday];
  const legacy = new Map([[dayKey, doc]]);
  const rows = new Map([[dayKey, [first, last]], [yesterday, [older]]]);

  it('preserves day order, manuscript priority, reverse entry order and full count', () => {
    const page = searchReview(days, rows, legacy, ' lifelog–记录 ', 2);
    expect(page.count).toBe(4);
    expect(page.results.map(row => row.id)).toEqual([doc.id, last.id]);
    expect(searchReview(days, rows, legacy, 'LifeLog--', 40).results.map(row => row.id))
      .toEqual([doc.id, last.id, first.id, older.id]);
  });

  it('uses filtered days and reflects replacements with the same id', () => {
    expect(searchReview([dayKey], rows, legacy, '长沙', 40).count).toBe(2);
    const edited = new Map([[dayKey, [{ ...first, note: '改过了', location: null }]]]);
    expect(searchReview(days, edited, legacy, '长沙', 40).count).toBe(0);
    expect(searchReview(days, edited, legacy, '改过', 40).count).toBe(1);
    expect(searchReview(days, edited, legacy, ' ', 40).count).toBe(0);
  });
});
