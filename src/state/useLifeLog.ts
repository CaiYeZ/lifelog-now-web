import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { withDriveSyncLock, type SyncLease } from './driveSyncLock';
import { LifeLogRepository } from '../data/repository';
import { parseBackupFile } from '../domain/backup';
import { backgroundStopId, createEntry, draftIsEmpty } from '../domain/entries';
import {
  type LegacyImportBase,
  type ImportedLegacyFile
} from '../domain/legacy';
import {
  applyImportedPreferences,
  PREFERENCES_EDITED_EVENT,
  readPortablePreferences
} from '../domain/preferences';
import { sortEntries, upsertSorted } from '../domain/markdown';
import {
  normalizeSyncEvery,
  PENDING_SAVES_KEY,
  readPendingSaves,
  syncDue,
  writePendingSaves
} from '../domain/syncCadence';
import { dayKeyAt } from '../domain/time';
import type {
  ActiveBackground,
  Entry,
  LegacyDocument,
  LocalSettings,
  LogDraft,
  PortablePreferences,
  SyncDeviceInfo
} from '../domain/types';
import { backgroundKindOf } from '../domain/types';
import {
  DriveRequestError,
  fetchDriveAccessToken,
  GoogleDriveRemote,
  synchronizeSnapshots,
  type SyncResult
} from '../services/drive';

const SETTINGS_KEY = 'lifelog.settings.v1';
const DEVICE_KEY = 'lifelog.deviceId.v1';
const BACKGROUND_KEY = 'lifelog.activeBackground.v1';
const TOKEN_KEY = 'lifelog.driveToken.v1';
const WRITE_KEY = 'lifelog.lastEntryWrite';
const DIRTY_KEY = 'lifelog.dirty.v1';

function sharedPendingSaves(threshold: number): number {
  return readPendingSaves(localStorage, localStorage.getItem(DIRTY_KEY) === '1' ? threshold : 0);
}

interface RowNotice {
  id: string;
  previous: string | null;
  writeId: string;
}

// Invalidate old snapshots before writing, so a failed write only costs a reload.
function advanceWriteId(): string {
  const id = crypto.randomUUID();
  localStorage.setItem(WRITE_KEY, id);
  return id;
}

function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function defaultDeviceName(): string {
  return /Android/i.test(navigator.userAgent) ? '安卓手机' : '电脑';
}

function defaultSettings(): LocalSettings {
  const envId =
    typeof import.meta.env.VITE_GOOGLE_CLIENT_ID === 'string'
      ? import.meta.env.VITE_GOOGLE_CLIENT_ID.trim()
      : '';
  return {
    dayBoundaryHour: 4,
    deviceName: defaultDeviceName(),
    googleClientId: envId,
    driveFolderName: 'Lifelog 同步',
    lastSyncAt: null,
    lastSyncDevices: null,
    lastBackupAt: null,
    syncEveryRecords: 1
  };
}

function parseStoredSyncDevices(value: unknown): SyncDeviceInfo[] | null {
  if (!Array.isArray(value)) return null;
  const devices = value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== 'object') return [];
    const raw = candidate as Record<string, unknown>;
    if (typeof raw.deviceId !== 'string' || raw.deviceId.length === 0) return [];
    return [{
      deviceId: raw.deviceId.slice(0, 200),
      deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim()
        ? raw.deviceName.trim().slice(0, 80)
        : null,
      generatedAt: typeof raw.generatedAt === 'number' && Number.isFinite(raw.generatedAt)
        ? raw.generatedAt
        : 0,
      isCurrent: raw.isCurrent === true
    }];
  });
  return devices.length > 0 ? devices : null;
}

function readSettings(): LocalSettings {
  const defaults = defaultSettings();
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<LocalSettings>;
    return {
      deviceName: typeof saved.deviceName === 'string' ? saved.deviceName : defaults.deviceName,
      driveFolderName: typeof saved.driveFolderName === 'string' ? saved.driveFolderName : defaults.driveFolderName,
      driveRevision: typeof saved.driveRevision === 'string' ? saved.driveRevision : undefined,
      googleClientId: typeof saved.googleClientId === 'string' ? saved.googleClientId : defaults.googleClientId,
      lastSyncAt: typeof saved.lastSyncAt === 'number' && Number.isFinite(saved.lastSyncAt) ? saved.lastSyncAt : null,
      dayBoundaryHour:
        Number.isInteger(saved.dayBoundaryHour) &&
        saved.dayBoundaryHour! >= 0 &&
        saved.dayBoundaryHour! <= 12
          ? saved.dayBoundaryHour!
          : defaults.dayBoundaryHour,
      lastBackupAt:
        typeof saved.lastBackupAt === 'number' && Number.isFinite(saved.lastBackupAt)
          ? saved.lastBackupAt
          : null,
      lastSyncDevices: parseStoredSyncDevices(saved.lastSyncDevices),
      syncEveryRecords: normalizeSyncEvery(saved.syncEveryRecords)
    };
  } catch {
    return defaults;
  }
}

function readBackground(deviceId: string): ActiveBackground | null {
  try {
    const raw =
      localStorage.getItem(`${BACKGROUND_KEY}.${deviceId}`) ?? localStorage.getItem(BACKGROUND_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveBackground>;
    if (
      typeof parsed.label !== 'string' ||
      !parsed.label.trim() ||
      typeof parsed.since !== 'number'
    ) {
      return null;
    }
    return {
      label: parsed.label,
      kind: backgroundKindOf((parsed as Partial<ActiveBackground>).kind),
      since: parsed.since,
      offsetMinutes:
        typeof parsed.offsetMinutes === 'number' ? parsed.offsetMinutes : new Date().getTimezoneOffset(),
      entryId: typeof parsed.entryId === 'string' ? parsed.entryId : ''
    };
  } catch {
    return null;
  }
}

function sameTarget(a: LocalSettings, b: LocalSettings): boolean {
  return a.driveRevision === b.driveRevision && a.googleClientId === b.googleClientId &&
    a.driveFolderName === b.driveFolderName;
}

type DriveSession = { accessToken: string; expiresAt: number };

function readSessionToken({ googleClientId: clientId, driveRevision }: LocalSettings): DriveSession | null {
  if (!clientId.trim()) return null;
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { accessToken?: unknown; expiresAt?: unknown; clientId?: unknown; driveRevision?: unknown };
    if (
      typeof saved.accessToken !== 'string' ||
      typeof saved.expiresAt !== 'number' ||
      !Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now() ||
      saved.driveRevision !== driveRevision ||
      saved.clientId !== clientId.trim()
    ) {
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return { accessToken: saved.accessToken, expiresAt: saved.expiresAt };
  } catch {
    return null;
  }
}

function storeSessionToken(session: DriveSession, clientId: string, driveRevision?: string): void {
  try {
    sessionStorage.setItem(
      TOKEN_KEY,
      JSON.stringify({
        ...session,
        driveRevision,
        clientId: clientId.trim()
      })
    );
  } catch {
    // A browser with disabled session storage still keeps the token in memory.
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class EntryInsertError extends Error {}

export function useLifeLog() {
  const deviceIdRef = useRef<string>('');
  if (!deviceIdRef.current) deviceIdRef.current = getDeviceId();
  const deviceId = deviceIdRef.current;

  const [entries, setEntries] = useState<Entry[]>([]);
  const entriesRef = useRef<Entry[]>([]);
  const [legacyDocuments, setLegacyDocuments] = useState<LegacyDocument[]>([]);
  const legacyDocumentsRef = useRef<LegacyDocument[]>([]);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [settings, setSettings] = useState<LocalSettings>(() => readSettings());
  const settingsRef = useRef(settings);
  const [activeBackground, setActiveBackground] = useState<ActiveBackground | null>(null);
  const repositoryRef = useRef<LifeLogRepository | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const [initialToken] = useState(() => readSessionToken(settings));
  const [online, setOnline] = useState(() => navigator.onLine);
  const [session, setSession] = useState(initialToken);
  const connected = Boolean(session);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const lastAutoPullRef = useRef(0);
  const tokenRef = useRef(initialToken);
  const peerCache = useRef(new Map<string, string>());
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);
  const [pendingSaves, setPendingSavesState] = useState(() => sharedPendingSaves(settings.syncEveryRecords));
  const pendingSavesRef = useRef(pendingSaves);
  const [dirty, setDirtyState] = useState(
    () => localStorage.getItem(DIRTY_KEY) === '1' || pendingSaves > 0
  );
  const localVersionRef = useRef(0);
  const [localVersion, setLocalVersion] = useState(0);
  /** Signature of the last automatic attempt that failed, so errors do not retry in a loop. */
  const failedAutoSyncRef = useRef<string | null>(null);

  const lastWrite = useRef<string | null>(null);
  const applyEntries = useCallback((sorted: Entry[], writeId: string | null) => {
    lastWrite.current = writeId;
    entriesRef.current = sorted;
    setEntries(sorted);
  }, []);

  const applyLegacyDocuments = useCallback((next: LegacyDocument[]) => {
    const sorted = [...next].sort((a, b) => a.dayKey.localeCompare(b.dayKey));
    legacyDocumentsRef.current = sorted;
    setLegacyDocuments(sorted);
  }, []);

  const notifyPeers = useCallback((row?: RowNotice) => {
    channelRef.current?.postMessage({ type: 'lifelog-changed', row });
  }, []);

  const withWriteLock = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      const request = navigator.locks.request.bind(navigator.locks) as (
        name: string,
        callback: () => Promise<T>
      ) => Promise<T>;
      return request('lifelog-write', task);
    }
    return task();
  }, []);

  // Under lifelog-write, a matching token proves no other tab wrote since our
  // last save, even if its BroadcastChannel notification hasn't arrived yet.
  const prepareRow = useCallback(async (repo: LifeLogRepository) => {
    const previous = localStorage.getItem(WRITE_KEY);
    const cached = navigator.locks && previous && lastWrite.current === previous;
    const writeId = advanceWriteId();
    // A missed write may have changed either store. Do not publish a fresh
    // token for a stale manuscript list when saving a single entry.
    const base = cached ? entriesRef.current : sortEntries(await repo.all());
    if (!cached && navigator.locks) applyLegacyDocuments(await repo.allLegacyDocuments());
    return (entry: Entry) => {
      applyEntries(upsertSorted(base, entry), writeId);
      return { id: entry.id, previous, writeId };
    };
  }, [applyEntries, applyLegacyDocuments]);

  const saveRow = useCallback(async (repo: LifeLogRepository, entry: Entry) => {
    // Only failures before commit can safely offer another draft for retry.
    let publish;
    try {
      publish = await prepareRow(repo);
      await repo.insertEntry(entry);
    } catch (error) {
      throw new EntryInsertError(errorText(error));
    }
    return publish(entry);
  }, [prepareRow]);

  const setDirtyFlag = useCallback((value: boolean) => {
    setDirtyState(value);
    if (value) localStorage.setItem(DIRTY_KEY, '1');
    else localStorage.removeItem(DIRTY_KEY);
  }, []);

  const setPendingSaves = useCallback((value: number): number => {
    const clean = writePendingSaves(localStorage, value);
    pendingSavesRef.current = clean;
    setPendingSavesState(clean);
    return clean;
  }, []);

  const refreshPending = useCallback(() => {
    const count = sharedPendingSaves(settingsRef.current.syncEveryRecords);
    pendingSavesRef.current = count;
    setPendingSavesState(count);
    setDirtyState(count > 0 || localStorage.getItem(DIRTY_KEY) === '1');
  }, []);

  const clearSession = useCallback(() => {
    tokenRef.current = null;
    peerCache.current = new Map();
    setSession(null);
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // In-memory access has already been cleared.
    }
  }, []);

  const expireSession = useCallback(() => {
    if (tokenRef.current && tokenRef.current.expiresAt <= Date.now()) {
      clearSession();
      setSyncError('Drive 授权已到期。记录仍在本机，点击连接 Drive 并同步即可继续。');
    }
  }, [clearSession]);

  useEffect(() => {
    if (!session) return;
    // Background tabs and installed apps can sleep through the timer.
    const timer = window.setTimeout(expireSession, Math.max(0, session.expiresAt - Date.now()));
    window.addEventListener('focus', expireSession);
    window.addEventListener('pageshow', expireSession);
    document.addEventListener('visibilitychange', expireSession);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', expireSession);
      window.removeEventListener('pageshow', expireSession);
      document.removeEventListener('visibilitychange', expireSession);
    };
  }, [session, expireSession]);

  const applySettings = useCallback((next: LocalSettings) => {
    if (!sameTarget(next, settingsRef.current)) {
      clearSession();
      setSyncError(null);
      setSyncWarnings([]);
      setLastSyncSummary(null);
      failedAutoSyncRef.current = null;
      lastAutoPullRef.current = 0;
    }
    settingsRef.current = next;
    setSettings(next);
  }, [clearSession]);

  useEffect(() => {
    // A successful upload in another tab may clear the counter without a row change.
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (event.key === SETTINGS_KEY || event.key === null) applySettings(readSettings());
      if (event.key === PENDING_SAVES_KEY || event.key === DIRTY_KEY || event.key === null) {
        refreshPending();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [applySettings, refreshPending]);

  const markLocalChange = useCallback((savedRecords = 1) => {
    localVersionRef.current += 1;
    setLocalVersion(localVersionRef.current);
    // Called inside the write lock. A stale tab must not revive an uploaded batch.
    const stored = sharedPendingSaves(settingsRef.current.syncEveryRecords);
    setPendingSaves(stored + Math.max(1, savedRecords));
    setDirtyFlag(true);
  }, [setPendingSaves, setDirtyFlag]);

  useEffect(() => {
    const onPreferencesEdited = () => markLocalChange(1);
    window.addEventListener(PREFERENCES_EDITED_EVENT, onPreferencesEdited);
    return () => window.removeEventListener(PREFERENCES_EDITED_EVENT, onPreferencesEdited);
  }, [markLocalChange]);

  const applyBackground = useCallback(
    (next: ActiveBackground | null) => {
      setActiveBackground(next);
      const key = `${BACKGROUND_KEY}.${deviceIdRef.current}`;
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else {
        localStorage.removeItem(key);
        localStorage.removeItem(BACKGROUND_KEY);
      }
    },
    []
  );

  // A crash after the IndexedDB commit can leave the local activity marker behind.
  const restoreBackground = useCallback(() => {
    const marker = readBackground(deviceIdRef.current);
    if (marker) {
      const stopId = backgroundStopId(marker);
      const source = entriesRef.current.find(row => row.id === marker.entryId);
      if (entriesRef.current.some(row => row.id === stopId) ||
          (source && (source.deletedAt !== null || !source.background))) {
        setActiveBackground(null);
        return;
      }
      if (source?.background) {
        marker.label = source.background;
        marker.kind = backgroundKindOf(source.backgroundKind);
      }
    }
    setActiveBackground(marker);
  }, []);

  useEffect(() => {
    let disposed = false;
    let repository: LifeLogRepository | null = null;
    void LifeLogRepository.open()
      .then(async (repo) => {
        if (disposed) { repo.close(); return; }
        repository = repo;
        await withWriteLock(async () => {
          if (disposed) return;
          const [stored, storedLegacy] = await Promise.all([repo.all(), repo.allLegacyDocuments()]);
          if (disposed) return;
          repositoryRef.current = repo;
          const writeId = localStorage.getItem(WRITE_KEY) ?? advanceWriteId();
          applyEntries(sortEntries(stored), writeId);
          applyLegacyDocuments(storedLegacy);
          restoreBackground();
          setReady(true);
        });
      })
      .catch((error) => {
        if (disposed) return;
        repository?.close();
        repository = null;
        repositoryRef.current = null;
        setStorageError(errorText(error));
      });
    return () => {
      disposed = true;
      repository?.close();
      repositoryRef.current = null;
    };
  }, [applyEntries, applyLegacyDocuments, restoreBackground, withWriteLock]);

  /** Pick up writes committed by another tab and refresh local UI from IndexedDB. */
  const refreshFromRepository = useCallback(async (notice?: RowNotice) => {
    const repo = repositoryRef.current;
    if (!repo) return;
    try {
      // Trust only a contiguous update under the same lock. Read the actual
      // row from IndexedDB; no log content needs to travel over the channel.
      const current = localStorage.getItem(WRITE_KEY);
      const incremental = navigator.locks && current && notice?.writeId === current &&
        notice.previous && notice.previous === lastWrite.current;
      const row = incremental ? await repo.get(notice.id) : undefined;
      if (row) {
        applyEntries(upsertSorted(entriesRef.current, row), current);
      } else {
        const [stored, storedLegacy] = await Promise.all([repo.all(), repo.allLegacyDocuments()]);
        applyEntries(sortEntries(stored), current);
        applyLegacyDocuments(storedLegacy);
      }
      restoreBackground();
      refreshPending();
    } catch {
      // A failed refresh never erases what is already on screen; the next
      // successful mutation or reload will read the database again.
    }
  }, [applyEntries, applyLegacyDocuments, refreshPending, restoreBackground]);

  useEffect(() => {
    if (!ready) return;
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      refreshPending();
      // The write token is reserved before commit. Compare inside the same
      // lock as the writer, and never trust a matching token without locks.
      void withWriteLock(async () => {
        const current = localStorage.getItem(WRITE_KEY);
        if (navigator.locks && current && current === lastWrite.current) return;
        await refreshFromRepository();
      });
    };
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [ready, refreshFromRepository, refreshPending, withWriteLock]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('lifelog-web-tabs');
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<{ type?: string; row?: RowNotice }>) => {
      if (event.data?.type === 'lifelog-changed') void withWriteLock(() => refreshFromRepository(event.data.row));
    };
    return () => {
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [refreshFromRepository, withWriteLock]);

  useEffect(() => {
    const handleOnline = () => {
      // Coming back online is a fresh chance for a batch that previously failed.
      failedAutoSyncRef.current = null;
      setOnline(true);
    };
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<LocalSettings>) => {
    if ('syncEveryRecords' in patch) {
      patch = { ...patch, syncEveryRecords: normalizeSyncEvery(patch.syncEveryRecords) };
    }
    // Preserve settings saved in another tab and invalidate stale credentials.
    const next = { ...readSettings(), ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    applySettings(next);
  }, [applySettings]);

  // Serialize target changes with snapshot merges and pending-count settlement.
  const saveDriveTarget = useCallback((googleClientId: string, driveFolderName: string) =>
    withWriteLock(async () => {
      const current = readSettings();
      if (!sameTarget(current, settings)) {
        applySettings(current);
        return false;
      }
      updateSettings({
        googleClientId, driveFolderName, driveRevision: crypto.randomUUID(),
        lastSyncAt: null, lastSyncDevices: null
      });
      return true;
    }), [applySettings, settings, updateSettings, withWriteLock]);

  const addEntry = useCallback(
    async (
      input: LogDraft,
      options?: { draftVersion?: string; observedAt?: number }
    ): Promise<Entry> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      const draft: LogDraft = {
        ...input,
        items: [...input.items],
        note: input.note
      };
      if (draftIsEmpty(draft)) throw new Error('至少写下一件事、一个背景状态，或一句感想。');
      const now = new Date();
      const backfilled = options?.observedAt !== undefined;
      const observedAt = options?.observedAt ?? now.getTime();
      if (!Number.isFinite(observedAt)) throw new Error('记录时刻无效。');
      if (backfilled && observedAt > now.getTime()) {
        throw new Error('补记只能记录已经过去的时刻，不能晚于现在。');
      }
      // A backfilled moment keeps the offset of that historical instant, not of today.
      const offsetMinutes = backfilled
        ? new Date(observedAt).getTimezoneOffset()
        : now.getTimezoneOffset();
      const entry = createEntry(
        {
          ...draft,
          now,
          observedAt,
          offsetMinutes,
          backfilled,
          dayKey: dayKeyAt(observedAt, offsetMinutes, settingsRef.current.dayBoundaryHour)
        },
        deviceIdRef.current
      );
      // Concurrent submissions of the same immutable draft must share an insert key.
      const draftVersion = options?.draftVersion;
      if (draftVersion) entry.id = draftVersion === 'lifelog.composerDraft.v1'
        ? `legacy-draft-${deviceIdRef.current}`
        : draftVersion;
      return withWriteLock(async () => {
        const notice = await saveRow(repo, entry);
        markLocalChange();
        // A backfilled 此刻 describes what was true then; it must not become the current state.
        if (entry.mode === 'now' && entry.background && !entry.backfilled) {
          applyBackground({
            label: entry.background,
            kind: backgroundKindOf(entry.backgroundKind),
            since: entry.observedAt,
            offsetMinutes: entry.offsetMinutes,
            entryId: entry.id
          });
        }
        notifyPeers(notice);
        return entry;
      });
    },
    [applyBackground, markLocalChange, notifyPeers, saveRow, withWriteLock]
  );

  const editExisting = useCallback(
    async (base: Entry, draft: LogDraft): Promise<Entry | null> => {
      const { id } = base;
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        if (draftIsEmpty(draft)) throw new Error('记录不能留空；如果不再需要，可以删除这一条。');
        const publish = await prepareRow(repo);
        const next = await repo.editIfCurrent(base, draft, deviceIdRef.current);
        if (!next) return base;
        const notice = publish(next);
        markLocalChange();
        const active = readBackground(deviceIdRef.current);
        if (active?.entryId === id) {
          if (next.background) {
            applyBackground({
              ...active,
              label: next.background,
              kind: backgroundKindOf(next.backgroundKind)
            });
          } else {
            applyBackground(null);
          }
        }
        notifyPeers(notice);
        return next;
      });
    },
    [applyBackground, markLocalChange, notifyPeers, prepareRow, withWriteLock]
  );

  const removeExisting = useCallback(
    async (base: Entry): Promise<boolean> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        const publish = await prepareRow(repo);
        const next = await repo.deleteIfCurrent(base, deviceIdRef.current);
        if (!next) return false;
        const notice = publish(next);
        markLocalChange();
        const active = readBackground(deviceIdRef.current);
        if (active?.entryId === base.id) applyBackground(null);
        notifyPeers(notice);
        return true;
      });
    },
    [applyBackground, markLocalChange, notifyPeers, prepareRow, withWriteLock]
  );

  const stopBackground = useCallback(async (): Promise<Entry | null> => {
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');
    // Queue the write, not the observation: both day boundary and time zone can change.
    const now = new Date();
    const observedAt = now.getTime();
    const offsetMinutes = now.getTimezoneOffset();
    const dayKey = dayKeyAt(observedAt, offsetMinutes, settingsRef.current.dayBoundaryHour);
    return withWriteLock(async () => {
      const active = readBackground(deviceIdRef.current);
      if (!active || !activeBackground || backgroundStopId(active) !== backgroundStopId(activeBackground)) {
        restoreBackground();
        return null;
      }
      const publish = await prepareRow(repo);
      const saved = await repo.finishBackground(active, { observedAt, offsetMinutes, dayKey }, deviceIdRef.current);
      if (saved) {
        const notice = publish(saved);
        markLocalChange();
        notifyPeers(notice);
      }
      const latest = readBackground(deviceIdRef.current);
      if (latest && backgroundStopId(latest) === backgroundStopId(active)) {
        try {
          applyBackground(null);
        } catch {
          // The cutoff is durable. Recovery also checks it before showing the dock.
        }
      } else {
        setActiveBackground(latest);
      }
      return saved;
    });
  }, [activeBackground, applyBackground, markLocalChange, notifyPeers, prepareRow, restoreBackground, withWriteLock]);

  const mergeIncoming = useCallback(
    async (
      incoming: Entry[],
      incomingLegacyDocuments: LegacyDocument[] = []
    ): Promise<{
      added: number;
      updated: number;
      conflicts: number;
      legacyAdded: number;
      legacyUpdated: number;
    }> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        const writeId = advanceWriteId();
        const result = await repo.mergeSnapshot(incoming, incomingLegacyDocuments);
        applyEntries(sortEntries(result.entries), writeId);
        applyLegacyDocuments(result.legacyDocuments);
        if (result.changed) {
          const { added, updated, legacyAdded, legacyUpdated } = result.summary;
          markLocalChange(added + updated + legacyAdded + legacyUpdated);
          notifyPeers();
        }
        return result.summary;
      });
    },
    [applyEntries, applyLegacyDocuments, markLocalChange, notifyPeers, withWriteLock]
  );

  const readExportSnapshot = useCallback(async (format: 'json' | 'markdown') => {
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');
    if (format === 'markdown') return { entries: sortEntries(await repo.all()), legacyDocuments: [] };
    const { entries, legacyDocuments } = await repo.exportSnapshot();
    return {
      entries: sortEntries(entries),
      legacyDocuments: legacyDocuments.sort((a, b) => a.dayKey.localeCompare(b.dayKey))
    };
  }, []);

  const importBackupText = useCallback(
    async (text: string) => {
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        throw new Error('文件不是有效的 JSON，未导入任何内容。');
      }
      const backup = parseBackupFile(value);
      const merged = await mergeIncoming(backup.entries, backup.legacyDocuments);
      // The IndexedDB transaction is already committed, even if localStorage fails.
      try {
        return { ...merged, ...applyImportedPreferences(backup.preferences), preferencesFailed: false };
      } catch {
        return { ...merged, quickItemsAdded: 0, commonLinksAdded: 0, preferencesFailed: true };
      }
    },
    [mergeIncoming]
  );

  const importLegacyDocuments = useCallback(
    async (
      files: ImportedLegacyFile[],
      expected: LegacyImportBase
    ): Promise<{ added: number; updated: number; unchanged: number; skippedRecorded: number }> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        advanceWriteId();
        const plan = await repo.importLegacyIfCurrent(files, expected);
        if (!plan) {
          await refreshFromRepository();
          throw new Error('预览后相关日期的记录或原稿已变化，未写入任何原稿，请重新预览。');
        }
        const touched = [...plan.additions, ...plan.updates];
        if (touched.length) {
          applyLegacyDocuments(plan.next);
          markLocalChange(touched.length);
          notifyPeers();
        }
        return {
          added: plan.additions.length,
          updated: plan.updates.length,
          unchanged: plan.unchanged.length,
          skippedRecorded: plan.skippedRecorded.length
        };
      });
    },
    [applyLegacyDocuments, markLocalChange, notifyPeers, refreshFromRepository, withWriteLock]
  );

  const removeLegacyDocument = useCallback(
    async (base: LegacyDocument): Promise<boolean> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        advanceWriteId();
        const next = await repo.deleteLegacyIfCurrent(base);
        if (!next) return false;
        applyLegacyDocuments(next);
        markLocalChange();
        notifyPeers();
        return true;
      });
    },
    [applyLegacyDocuments, markLocalChange, notifyPeers, withWriteLock]
  );

  const runSync = useCallback(async (target: LocalSettings, interactive: boolean, lease?: SyncLease): Promise<SyncResult> => {
    if (syncingRef.current) throw new Error('正在同步，请稍候。');
    if (!navigator.onLine) throw new Error('现在离线。记录仍保存在本机，联网后再同步。');
    const ensureCurrent = () => {
      lease?.check();
      const current = readSettings();
      if (!sameTarget(target, current)) {
        applySettings(current);
        throw new Error('同步配置已更改，请重新连接。');
      }
    };
    ensureCurrent();
    const clientId = target.googleClientId.trim();
    if (!clientId) throw new Error('还没有配置 Google OAuth 客户端 ID。');
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');

    // Recheck after waiting for another tab. Automatic sync must never open OAuth.
    expireSession();
    if (!interactive && !tokenRef.current) throw new Error('请先连接 Drive。');
    syncingRef.current = true;
    setSyncing(true);
    setSyncError(null);
    setSyncWarnings([]);
    let pageLeft = false;
    const onPageHide = () => { pageLeft = true; };
    const startPendingSaves = sharedPendingSaves(settingsRef.current.syncEveryRecords);
    try {
      window.addEventListener('pagehide', onPageHide);
      let token = tokenRef.current?.accessToken;
      if (!token) {
        const grant = await fetchDriveAccessToken(clientId);
        ensureCurrent();
        token = grant.accessToken;
        const next = { accessToken: token, expiresAt: Date.now() + grant.expiresIn * 1_000 };
        tokenRef.current = next;
        peerCache.current = new Map();
        setSession(next);
        storeSessionToken(next, clientId, target.driveRevision);
      }
      failedAutoSyncRef.current = null;
      const remote = new GoogleDriveRemote(token, target.driveFolderName.trim() || 'Lifelog 同步', (url, init) => {
        ensureCurrent();
        if (pageLeft) throw new Error('页面已离开，请重新同步。');
        expireSession();
        if (!tokenRef.current) throw new Error('Drive 授权已到期，请重新连接。');
        if (!navigator.onLine) throw new Error('现在离线，请联网后再同步。');
        return fetch(url, lease ? { ...init, signal: lease.signal } : init);
      });
      let result: SyncResult;
      try {
        result = await synchronizeSnapshots(entriesRef.current, deviceIdRef.current, remote, {
          peerCache: peerCache.current,
          deviceName: target.deviceName,
          localLegacyDocuments: legacyDocumentsRef.current,
          localPreferences: readPortablePreferences(),
          onMerged: (merged, mergedLegacyDocuments) => withWriteLock(async () => {
            ensureCurrent();
            const writeId = advanceWriteId();
            const combined = await repo.mergeSnapshot(merged, mergedLegacyDocuments);
            applyEntries(sortEntries(combined.entries), writeId);
            applyLegacyDocuments(combined.legacyDocuments);
            if (combined.changed) notifyPeers();
            return combined;
          })
        });
      } catch (error) {
        ensureCurrent();
        if (error instanceof DriveRequestError && error.status === 401) {
          clearSession();
        }
        throw error;
      }

      ensureCurrent();
      setSyncWarnings(result.warnings);
      if (!result.uploaded) {
        const message = `已合并其他设备的记录，但上传本机快照失败：${result.uploadError ?? '未知错误'}`;
        setSyncError(message);
        throw new Error(message);
      }
      // Saves made during upload stay pending for the next sync.
      await withWriteLock(async () => {
        ensureCurrent();
        // A confirmed upload settles local saves even if a peer was skipped.
        if (!result.partialMessage) {
          updateSettings({ lastSyncAt: Date.now(), lastSyncDevices: result.devices });
        }
        const count = sharedPendingSaves(settingsRef.current.syncEveryRecords);
        const remaining = Math.max(0, count - startPendingSaves);
        setPendingSaves(remaining);
        setDirtyFlag(remaining > 0);
      });
      ensureCurrent();
      failedAutoSyncRef.current = null;
      const { quickItemsAdded, commonLinksAdded } = result.preferencesAdded;
      const prefsNote = quickItemsAdded || commonLinksAdded
        ? `；同步常写 ${quickItemsAdded} 项、常用链接 ${commonLinksAdded} 个`
        : '';
      setLastSyncSummary(
        result.partialMessage ?? `已同步 ${result.fileCount} 个设备快照 · ${result.conflicts ? `保留 ${result.conflicts} 处并行修改` : '没有冲突'}${prefsNote}`
      );
      return result;
    } catch (error) {
      ensureCurrent();
      setSyncError(errorText(error));
      throw error;
    } finally {
      window.removeEventListener('pagehide', onPageHide);
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [applyEntries, applyLegacyDocuments, applySettings, clearSession, expireSession, setDirtyFlag, setPendingSaves, updateSettings, notifyPeers, withWriteLock]);

  const syncWithDrive = useCallback(async (interactive = true): Promise<SyncResult> => {
    const target = settingsRef.current;
    return withDriveSyncLock(lease => runSync(target, interactive, lease));
  }, [runSync]);

  useEffect(() => {
    if (!ready || !connected || !online || !dirty || syncing) return;
    if (!syncDue(pendingSaves, settings.syncEveryRecords)) return;
    const signature = `${pendingSaves}:${localVersion}:${settings.syncEveryRecords}`;
    if (failedAutoSyncRef.current === signature) return;
    const timer = window.setTimeout(() => {
      if (!tokenRef.current) return;
      void syncWithDrive(false).catch(() => {
        // Keep the pending saves for the next save, reconnect or manual sync,
        // but do not spin on the same failed batch every second.
        failedAutoSyncRef.current =
          `${pendingSavesRef.current}:${localVersionRef.current}:${settingsRef.current.syncEveryRecords}`;
      });
    }, 1_200);
    return () => window.clearTimeout(timer);
  }, [
    connected,
    dirty,
    localVersion,
    online,
    pendingSaves,
    ready,
    settings.syncEveryRecords,
    syncWithDrive,
    syncing
  ]);

  // A write-triggered upload never notices edits made on the other device.
  // With a still-valid session token, pull once when opening and whenever the
  // app returns to the foreground or the network comes back.
  useEffect(() => {
    if (!ready || !connected || !online) return;
    const pullIfDue = () => {
      if (!tokenRef.current || document.visibilityState === 'hidden') return;
      if (Date.now() - lastAutoPullRef.current < 10_000) return;
      // Syncing also uploads locally saved records. Until the configured number
      // of saves is reached, leave this batch alone so the cadence is honored.
      if (
        localStorage.getItem(DIRTY_KEY) === '1' &&
        !syncDue(pendingSavesRef.current, settingsRef.current.syncEveryRecords)
      ) {
        return;
      }
      lastAutoPullRef.current = Date.now();
      void syncWithDrive(false).catch(() => undefined);
    };
    const initialTimer = window.setTimeout(pullIfDue, 500);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') pullIfDue();
    };
    window.addEventListener('focus', pullIfDue);
    window.addEventListener('online', pullIfDue);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(initialTimer);
      window.removeEventListener('focus', pullIfDue);
      window.removeEventListener('online', pullIfDue);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [connected, online, ready, syncWithDrive]);

  const visibleLegacyDocuments = useMemo(
    () => legacyDocuments.filter((document) => !document.deletedAt),
    [legacyDocuments]
  );

  return {
    entries,
    legacyDocuments: visibleLegacyDocuments,
    allLegacyDocuments: legacyDocuments,
    ready,
    storageError,
    deviceId,
    settings,
    updateSettings,
    saveDriveTarget,
    addEntry,
    editExisting,
    removeExisting,
    activeBackground,
    stopBackground,
    readExportSnapshot,
    importBackupText,
    importLegacyDocuments,
    removeLegacyDocument,
    online,
    connected,
    syncing,
    syncError,
    syncWarnings,
    lastSyncSummary,
    dirty,
    pendingSaves,
    syncWithDrive
  };
}

export type LifeLogApi = ReturnType<typeof useLifeLog>;
