import { describe, expect, it } from 'vitest';
import {
  addQuickItem,
  normalizeQuickItem,
  parseStoredQuickItems,
  removeQuickItem
} from './quickItems';

describe('user-created quick items', () => {
  it('normalises user input and rejects empty or duplicate shortcuts', () => {
    expect(normalizeQuickItem('  - 吃 午饭  ')).toBe('吃 午饭');
    expect(addQuickItem([], '   ')).toHaveProperty('error');
    expect(addQuickItem(['喝水'], '喝水')).toHaveProperty('error');
    const added = addQuickItem(['喝水'], '吃午饭');
    expect('items' in added && added.items).toEqual(['喝水', '吃午饭']);
  });

  it('reads only explicitly saved shortcuts and removes one without touching others', () => {
    expect(parseStoredQuickItems(null)).toEqual([]);
    expect(parseStoredQuickItems('{"not":"a list"}')).toEqual([]);
    expect(parseStoredQuickItems('["喝水", " 喝水 ", "", 3, "吃午饭"]')).toEqual(['喝水', '吃午饭']);
    expect(removeQuickItem(['喝水', '吃午饭'], '喝水')).toEqual(['吃午饭']);
  });
});
