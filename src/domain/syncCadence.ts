/**
 * Automatic sync cadence: after every N local saves, run one sync.
 * The pending counter survives reloads so an interrupted batch is not lost.
 */
export const SYNC_EVERY_MIN = 1;
export const SYNC_EVERY_MAX = 100;
export const SYNC_EVERY_DEFAULT = 1;
export const PENDING_SAVES_KEY = 'lifelog.pendingSaves.v1';

type SyncCadenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Settings may come from an old local storage value; always return a usable integer. */
export function normalizeSyncEvery(value: unknown): number {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) return SYNC_EVERY_DEFAULT;
  return Math.min(SYNC_EVERY_MAX, Math.max(SYNC_EVERY_MIN, Math.round(number)));
}

/**
 * Read how many local saves happened since the last successful sync.
 * When an older version left the dirty flag without a counter, treat the
 * threshold as already met so upgrading never strands unsynced records.
 */
export function readPendingSaves(
  storage: Pick<Storage, 'getItem'>,
  legacyDirtyThreshold = 0
): number {
  const raw = storage.getItem(PENDING_SAVES_KEY);
  if (raw !== null && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return legacyDirtyThreshold > 0 ? normalizeSyncEvery(legacyDirtyThreshold) : 0;
}

/** Persist the counter; returns the cleaned value that was stored. */
export function writePendingSaves(storage: SyncCadenceStorage, count: number): number {
  const clean = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (clean > 0) storage.setItem(PENDING_SAVES_KEY, String(clean));
  else storage.removeItem(PENDING_SAVES_KEY);
  return clean;
}

/** A sync is due once the saved-record count reaches the configured frequency. */
export function syncDue(pendingSaves: number, syncEveryRecords: number): boolean {
  return pendingSaves >= normalizeSyncEvery(syncEveryRecords);
}
