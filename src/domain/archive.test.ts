import { describe, expect, it } from 'vitest';
import { buildArchiveYears } from './archive';

describe('archive year and month grouping', () => {
  it('groups across multiple years newest first and removes duplicate days', () => {
    const archive = buildArchiveYears([
      '2026-12-25', '2026-12-24', '2025-12-31', '2025-01-02', '2026-01-01', '2026-12-24', 'bad'
    ]);
    expect(archive.map((year) => year.year)).toEqual([2026, 2025]);
    expect(archive[0].months).toHaveLength(12);
    expect(archive[0].months.map((month) => month.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(archive[0].months.at(-1)?.days).toEqual(['2026-12-25', '2026-12-24']);
    expect(archive[0].months[0].days).toEqual(['2026-01-01']);
    expect(archive[1].months.filter((month) => month.days.length > 0)).toMatchObject([
      { key: '2025-01', month: 1, days: ['2025-01-02'] },
      { key: '2025-12', month: 12, days: ['2025-12-31'] }
    ]);
    expect(archive[1].months).toHaveLength(12);
    expect(archive[1].months.filter((month) => month.days.length === 0)).toHaveLength(10);
  });

  it('returns no groups for an empty archive', () => {
    expect(buildArchiveYears([])).toEqual([]);
  });
});
