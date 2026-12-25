import type { Entry } from './types';

export type TimelineOrder = 'asc' | 'desc';

export function orderDayEntries<T>(chronological: T[], order: TimelineOrder): T[] {
  return order === 'desc' ? [...chronological].reverse() : chronological;
}

/**
 * "Show location only when it changes" is a chronological fact. Reversing the
 * visual list must not make a location look newly changed at the wrong entry.
 */
export function chronologicalPreviousLocations(
  entries: Pick<Entry, 'id' | 'location'>[]
): Map<string, string | null> {
  const previous = new Map<string, string | null>();
  entries.forEach((entry, index) => {
    previous.set(entry.id, index > 0 ? entries[index - 1].location : null);
  });
  return previous;
}
