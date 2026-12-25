import { describe, expect, it } from 'vitest';
import {
  activityIntensity,
  buildActivityCalendar,
  buildActivityMap
} from './activity';
import { createEntry } from './entries';
import { createLegacyDocument } from './legacy';

describe('activity calendar', () => {
  it('counts new time blocks and imported manuscript blocks without inventing durations', () => {
    const entry = createEntry(
      {
        now: new Date(2026, 11, 25, 17, 25),
        dayKey: '2026-12-25',
        mode: 'cutoff',
        items: ['一'],
        note: '',
        background: null,
        location: null
      },
      'device'
    );
    const legacy = createLegacyDocument(
      {
        dayKey: '2026-12-24',
        sourcePath: '2026-12/2026-12-24.md',
        content: '@某地\n\n**08:00 截止**\n\n- A\n\n**09:00 截止**\n\n- B\n'
      },
      100
    );
    const map = buildActivityMap([entry], [legacy]);
    expect(map.get('2026-12-25')).toEqual({ count: 1, newEntries: 1, legacyBlocks: 0 });
    expect(map.get('2026-12-24')).toEqual({ count: 2, newEntries: 0, legacyBlocks: 2 });
    expect(activityIntensity(0)).toBe(0);
    expect(activityIntensity(2)).toBe(1);
    expect(activityIntensity(8)).toBe(4);
  });

  it('lays a leap year out in Monday-first week columns', () => {
    const calendar = buildActivityCalendar(2028);
    expect(calendar.cells).toHaveLength(366);
    expect(calendar.cells[0]).toMatchObject({ dayKey: '2028-01-01', weekday: 5 });
    expect(calendar.monthLabels[0]).toEqual({ month: 1, week: 0 });
    expect(calendar.weekCount).toBeGreaterThanOrEqual(52);
  });
});
