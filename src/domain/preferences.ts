import {
  addCommonLink,
  COMMON_LINKS_KEY,
  parseStoredCommonLinks,
  type CommonLink
} from './commonLinks';
import {
  addQuickItem,
  parseStoredQuickItems,
  QUICK_ITEMS_KEY
} from './quickItems';
import type { BackgroundKind, PortablePreferences } from './types';

export const PREFERENCE_KEYS = {
  quickItems: QUICK_ITEMS_KEY,
  commonLinks: COMMON_LINKS_KEY,
  captureTimelineOrder: 'lifelog.captureTimelineOrder.v1',
  backgroundKind: 'lifelog.lastBackgroundKind.v1',
  customShoppingPlatforms: 'lifelog.shoppingPlatforms.v1'
} as const;

export const PREFERENCES_CHANGED_EVENT = 'lifelog-preferences-changed';
/** Fired only when the user edits shared preferences in this tab (not when sync imports them). */
export const PREFERENCES_EDITED_EVENT = 'lifelog-preferences-edited';

export function notifyPreferencesEdited(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PREFERENCES_EDITED_EVENT));
  }
}
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function cleanPlatforms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.replace(/[\s[\]{}()<>]/g, '').slice(0, 20))
      .filter(Boolean)
  )].slice(0, 24);
}

function defaults(): PortablePreferences {
  return {
    quickItems: [],
    commonLinks: [],
    captureTimelineOrder: 'newest',
    backgroundKind: 'media',
    customShoppingPlatforms: []
  };
}

function storageOrDefault(storage?: PreferenceStorage): PreferenceStorage {
  return storage ?? window.localStorage;
}

export function readPortablePreferences(storage?: PreferenceStorage): PortablePreferences {
  const store = storageOrDefault(storage);
  return {
    quickItems: parseStoredQuickItems(store.getItem(PREFERENCE_KEYS.quickItems)),
    commonLinks: parseStoredCommonLinks(store.getItem(PREFERENCE_KEYS.commonLinks)),
    captureTimelineOrder: store.getItem(PREFERENCE_KEYS.captureTimelineOrder) === 'oldest' ? 'oldest' : 'newest',
    backgroundKind: store.getItem(PREFERENCE_KEYS.backgroundKind) === 'waiting' ? 'waiting' : 'media',
    customShoppingPlatforms: cleanPlatforms((() => {
      try {
        return JSON.parse(store.getItem(PREFERENCE_KEYS.customShoppingPlatforms) ?? '[]');
      } catch {
        return [];
      }
    })())
  };
}

/** Validate preferences present in a backup; older backups simply omit this field. */
export function sanitizePreferences(value: unknown): PortablePreferences | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Partial<PortablePreferences>;
  const quickItems = parseStoredQuickItems(JSON.stringify(source.quickItems ?? []));
  const commonLinks = parseStoredCommonLinks(JSON.stringify(source.commonLinks ?? []));
  return {
    quickItems,
    commonLinks,
    captureTimelineOrder: source.captureTimelineOrder === 'oldest' ? 'oldest' : 'newest',
    backgroundKind: source.backgroundKind === 'waiting' ? 'waiting' : 'media',
    customShoppingPlatforms: cleanPlatforms(source.customShoppingPlatforms)
  };
}

function writePreferences(preferences: PortablePreferences, store: PreferenceStorage): void {
  const values: [string, string][] = [
    [PREFERENCE_KEYS.quickItems, JSON.stringify(preferences.quickItems)],
    [PREFERENCE_KEYS.commonLinks, JSON.stringify(preferences.commonLinks)],
    [PREFERENCE_KEYS.captureTimelineOrder, preferences.captureTimelineOrder],
    [PREFERENCE_KEYS.backgroundKind, preferences.backgroundKind],
    [PREFERENCE_KEYS.customShoppingPlatforms, JSON.stringify(preferences.customShoppingPlatforms)]
  ];
  const written: { key: string; before: string | null; value: string }[] = [];
  try {
    for (const [key, value] of values) {
      const before = store.getItem(key);
      if (before === value) continue;
      store.setItem(key, value);
      written.push({ key, before, value });
    }
  } catch (error) {
    // localStorage has no transactions. Leave later changes from other tabs alone.
    for (const { key, before, value } of written.reverse()) {
      try {
        if (store.getItem(key) !== value) continue;
        if (before === null) store.removeItem(key);
        else store.setItem(key, before);
      } catch {
        // Storage may still be unavailable. Continue restoring the other keys.
      }
    }
    throw error;
  }
}

export function writePortablePreferences(
  preferences: PortablePreferences,
  storage?: PreferenceStorage
): void {
  writePreferences(preferences, storageOrDefault(storage));
}

/**
 * Restore portable preferences from a backup. Quick items and links are unioned
 * with what is already here; device display choices are restored as saved.
 */
export function applyImportedPreferences(
  incoming: PortablePreferences | undefined | null,
  storage?: PreferenceStorage
): { quickItemsAdded: number; commonLinksAdded: number } {
  if (!incoming) return { quickItemsAdded: 0, commonLinksAdded: 0 };
  const store = storageOrDefault(storage);
  const current = readPortablePreferences(store);
  let quickItems = current.quickItems;
  let quickItemsAdded = 0;
  for (const item of incoming.quickItems) {
    const result = addQuickItem(quickItems, item);
    if ('items' in result) {
      quickItems = result.items;
      quickItemsAdded += 1;
    }
  }
  let commonLinks: CommonLink[] = current.commonLinks;
  let commonLinksAdded = 0;
  for (const link of incoming.commonLinks) {
    const result = addCommonLink(commonLinks, { label: link.label, url: link.url });
    if ('links' in result) {
      commonLinks = result.links;
      commonLinksAdded += 1;
    }
  }
  const next: PortablePreferences = {
    quickItems,
    commonLinks,
    captureTimelineOrder: incoming.captureTimelineOrder,
    backgroundKind: incoming.backgroundKind,
    customShoppingPlatforms: cleanPlatforms([
      ...current.customShoppingPlatforms,
      ...incoming.customShoppingPlatforms
    ])
  };
  writePreferences(next, store);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PREFERENCES_CHANGED_EVENT));
  }
  return { quickItemsAdded, commonLinksAdded };
}

export function backgroundKindPreference(value: unknown): BackgroundKind {
  return value === 'waiting' ? 'waiting' : 'media';
}
