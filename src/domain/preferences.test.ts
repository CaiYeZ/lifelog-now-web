import { describe, expect, it } from 'vitest';
import {
  applyImportedPreferences,
  PREFERENCE_KEYS,
  readPortablePreferences,
  sanitizePreferences
} from './preferences';
import type { PortablePreferences } from './types';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    data
  };
}

describe('portable preferences', () => {
  it('rolls back only its own preference writes after a late failure', () => {
    const storage = memoryStorage();
    storage.setItem(PREFERENCE_KEYS.quickItems, '["原有"]');
    storage.setItem(PREFERENCE_KEYS.captureTimelineOrder, 'newest');
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === PREFERENCE_KEYS.customShoppingPlatforms) {
        write(PREFERENCE_KEYS.quickItems, '["另一页新增"]');
        throw new Error('quota');
      }
      write(key, value);
    };
    expect(() => applyImportedPreferences({
      quickItems: ['导入'], commonLinks: [], captureTimelineOrder: 'oldest',
      backgroundKind: 'waiting', customShoppingPlatforms: ['平台']
    }, storage)).toThrow('quota');
    expect(storage.getItem(PREFERENCE_KEYS.quickItems)).toBe('["另一页新增"]');
    expect(storage.getItem(PREFERENCE_KEYS.captureTimelineOrder)).toBe('newest');
    expect(storage.getItem(PREFERENCE_KEYS.commonLinks)).toBeNull();
    expect(storage.getItem(PREFERENCE_KEYS.backgroundKind)).toBeNull();
  });

  it('reads saved quick items, links, order, kind and platforms', () => {
    const storage = memoryStorage();
    storage.setItem(PREFERENCE_KEYS.quickItems, JSON.stringify(['洗漱']));
    storage.setItem(PREFERENCE_KEYS.commonLinks, JSON.stringify([
      { id: 'a', label: '示例', url: 'https://example.com' }
    ]));
    storage.setItem(PREFERENCE_KEYS.captureTimelineOrder, 'oldest');
    storage.setItem(PREFERENCE_KEYS.backgroundKind, 'waiting');
    storage.setItem(PREFERENCE_KEYS.customShoppingPlatforms, JSON.stringify(['山姆']));
    expect(readPortablePreferences(storage)).toMatchObject({
      quickItems: ['洗漱'],
      commonLinks: [{ label: '示例', url: 'https://example.com/' }],
      captureTimelineOrder: 'oldest',
      backgroundKind: 'waiting',
      customShoppingPlatforms: ['山姆']
    });
  });

  it('sanitises backup preferences and falls back to safe defaults', () => {
    const parsed = sanitizePreferences({
      quickItems: ['早饭', '早饭', '', 2],
      commonLinks: [{ id: 'x', label: 'A', url: 'example.com' }],
      captureTimelineOrder: 'unknown',
      backgroundKind: 'invalid',
      customShoppingPlatforms: ['1688', '1688']
    }) as PortablePreferences;
    expect(parsed.quickItems).toEqual(['早饭']);
    expect(parsed.commonLinks[0].url).toBe('https://example.com/');
    expect(parsed.captureTimelineOrder).toBe('newest');
    expect(parsed.backgroundKind).toBe('media');
    expect(parsed.customShoppingPlatforms).toEqual(['1688']);
    expect(sanitizePreferences('nope')).toBeNull();
  });

  it('restores device choices and unions quick items and links without duplicates', async () => {
    const storage = memoryStorage();
    storage.setItem(PREFERENCE_KEYS.quickItems, JSON.stringify(['喝水']));
    storage.setItem(PREFERENCE_KEYS.commonLinks, JSON.stringify([
      { id: 'a', label: '示例', url: 'https://example.com/' }
    ]));
    const result = applyImportedPreferences({
      quickItems: ['喝水', '吃早饭'],
      commonLinks: [
        { id: 'x', label: '重复地址', url: 'https://example.com' },
        { id: 'y', label: '新链接', url: 'https://new.example.org' }
      ],
      captureTimelineOrder: 'oldest',
      backgroundKind: 'waiting',
      customShoppingPlatforms: ['山姆']
    }, storage);
    expect(result).toEqual({ quickItemsAdded: 1, commonLinksAdded: 1 });
    const saved = readPortablePreferences(storage);
    expect(saved.quickItems).toEqual(['喝水', '吃早饭']);
    expect(saved.commonLinks.map((link) => link.url)).toEqual([
      'https://example.com/',
      'https://new.example.org/'
    ]);
    expect(saved.captureTimelineOrder).toBe('oldest');
    expect(saved.backgroundKind).toBe('waiting');
    expect(saved.customShoppingPlatforms).toEqual(['山姆']);
  });
});
