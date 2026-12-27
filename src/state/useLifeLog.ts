import { useCallback, useEffect, useRef, useState } from 'react';
import { LifeLogRepository } from '../data/repository';
import { parseBackupFile } from '../domain/backup';
import { createEntry, draftIsEmpty } from '../domain/entries';
import {
  mergeLegacyDocuments,
  planLegacyImport,
  type ImportedLegacyFile
} from '../domain/legacy';
import { deleteEntry, editEntry, mergeCollections, stableStringify } from '../domain/merge';
import { applyImportedPreferences } from '../domain/preferences';
import { sortEntries, upsertSorted } from '../domain/markdown';
import {
  normalizeSyncEvery,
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
      ...defaults,
      ...saved,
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

function readSessionToken(clientId: string): string | null {
  if (!clientId.trim()) return null;
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { accessToken?: unknown; expiresAt?: unknown; clientId?: unknown };
    if (
      typeof saved.accessToken !== 'string' ||
      typeof saved.expiresAt !== 'number' ||
      saved.expiresAt <= Date.now() + 30_000 ||
      saved.clientId !== clientId.trim()
    ) {
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return saved.accessToken;
  } catch {
    return null;
  }
}

function storeSessionToken(accessToken: string, expiresIn: number, clientId: string): void {
  try {
    sessionStorage.setItem(
      TOKEN_KEY,
      JSON.stringify({
        accessToken,
        expiresAt: Date.now() + expiresIn * 1_000,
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
  const [activeBackground, setActiveBackground] = useState<ActiveBackground | null>(() =>
    readBackground(deviceId)
  );
  const activeBackgroundRef = useRef(activeBackground);
  const repositoryRef = useRef<LifeLogRepository | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const restoredTokenRef = useRef<string | null>(readSessionToken(settings.googleClientId));
  const [online, setOnline] = useState(() => navigator.onLine);
  const [connected, setConnected] = useState(() => Boolean(restoredTokenRef.current));
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const lastAutoPullRef = useRef(0);
  const tokenRef = useRef<string | null>(restoredTokenRef.current);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);
  const [pendingSaves, setPendingSavesState] = useState(() =>
    readPendingSaves(
      localStorage,
      localStorage.getItem(DIRTY_KEY) === '1' ? settings.syncEveryRecords : 0
    )
  );
  const pendingSavesRef = useRef(pendingSaves);
  const [dirty, setDirtyState] = useState(
    () => localStorage.getItem(DIRTY_KEY) === '1' || pendingSaves > 0
  );
  const localVersionRef = useRef(0);
  const [localVersion, setLocalVersion] = useState(0);
  /** Signature of the last automatic attempt that failed, so errors do not retry in a loop. */
  const failedAutoSyncRef = useRef<string | null>(null);

  const lastWrite = useRef<string | null>(null);
  const applyEntries = useCallback((next: Entry[], writeId: string | null = null) => {
    lastWrite.current = writeId;
    const sorted = writeId ? next : sortEntries(next);
    entriesRef.current = sorted;
    setEntries(sorted);
  }, []);

  const applyLegacyDocuments = useCallback((next: LegacyDocument[]) => {
    const sorted = [...next].sort((a, b) => a.dayKey.localeCompare(b.dayKey));
    legacyDocumentsRef.current = sorted;
    setLegacyDocuments(sorted);
  }, []);

  const notifyPeers = useCallback(() => {
    channelRef.current?.postMessage({ type: 'lifelog-changed', at: Date.now() });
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
  const saveRow = useCallback(async (repo: LifeLogRepository, entry: Entry) => {
    const cached = navigator.locks && lastWrite.current &&
      lastWrite.current === localStorage.getItem(WRITE_KEY);
    const writeId = crypto.randomUUID();
    localStorage.setItem(WRITE_KEY, writeId);
    const base = cached ? entriesRef.current : sortEntries(await repo.all());
    await repo.put(entry);
    applyEntries(upsertSorted(base, entry), writeId);
  }, [applyEntries]);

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

  /**
   * Count local saves across tabs: localStorage is shared, so always take the
   * larger of the stored value and the in-memory one before adding.
   */
  const addPendingSaves = useCallback(
    (savedRecords: number) => {
      const increment = Math.max(1, Number.isFinite(savedRecords) ? Math.floor(savedRecords) : 1);
      const stored = readPendingSaves(localStorage);
      return setPendingSaves(Math.max(stored, pendingSavesRef.current) + increment);
    },
    [setPendingSaves]
  );

  const markLocalChange = useCallback((savedRecords = 1) => {
    localVersionRef.current += 1;
    setLocalVersion(localVersionRef.current);
    addPendingSaves(savedRecords);
    setDirtyFlag(true);
  }, [addPendingSaves, setDirtyFlag]);

  const applyBackground = useCallback(
    (next: ActiveBackground | null) => {
      activeBackgroundRef.current = next;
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

  useEffect(() => {
    let disposed = false;
    let repository: LifeLogRepository | null = null;
    void LifeLogRepository.open()
      .then(async (repo) => {
        if (disposed) { repo.close(); return; }
        repository = repo;
        const [stored, storedLegacy] = await Promise.all([
          repo.all(),
          repo.allLegacyDocuments()
        ]);
        if (disposed) return;
        repositoryRef.current = repo;
        applyEntries(stored);
        applyLegacyDocuments(storedLegacy);
        setReady(true);
      })
      .catch((error) => {
        if (disposed) return;
        setStorageError(`无法打开本机记录库：${errorText(error)}`);
        setReady(true);
      });
    return () => {
      disposed = true;
      repository?.close();
      repositoryRef.current = null;
    };
  }, [applyEntries, applyLegacyDocuments]);

  /** Pick up writes committed by another tab and refresh local UI from IndexedDB. */
  const refreshFromRepository = useCallback(async () => {
    const repo = repositoryRef.current;
    if (!repo) return;
    try {
      const [stored, storedLegacy] = await Promise.all([
        repo.all(),
        repo.allLegacyDocuments()
      ]);
      applyEntries(stored);
      applyLegacyDocuments(storedLegacy);
      const storedBackground = readBackground(deviceIdRef.current);
      activeBackgroundRef.current = storedBackground;
      setActiveBackground(storedBackground);
      // Pick up saves counted by another tab so its threshold is not overwritten.
      const storedPending = readPendingSaves(
        localStorage,
        localStorage.getItem(DIRTY_KEY) === '1' ? settingsRef.current.syncEveryRecords : 0
      );
      pendingSavesRef.current = storedPending;
      setPendingSavesState(storedPending);
    } catch {
      // A failed refresh never erases what is already on screen; the next
      // successful mutation or reload will read the database again.
    }
  }, [applyEntries, applyLegacyDocuments]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('lifelog-web-tabs');
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'lifelog-changed') void withWriteLock(refreshFromRepository);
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
    if ('googleClientId' in patch || 'driveFolderName' in patch) {
      tokenRef.current = null;
      try {
        sessionStorage.removeItem(TOKEN_KEY);
      } catch {
        // Nothing else to clear when session storage is unavailable.
      }
      setConnected(false);
      setSyncError(null);
    }
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      settingsRef.current = next;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const addEntry = useCallback(
    async (input: LogDraft): Promise<Entry> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      const draft: LogDraft = {
        ...input,
        items: [...input.items],
        note: input.note
      };
      if (draftIsEmpty(draft)) throw new Error('至少写下一件事、一个背景状态，或一句感想。');
      const now = new Date();
      const offsetMinutes = now.getTimezoneOffset();
      const entry = createEntry(
        {
          ...draft,
          now,
          dayKey: dayKeyAt(now.getTime(), offsetMinutes, settingsRef.current.dayBoundaryHour)
        },
        deviceIdRef.current
      );
      return withWriteLock(async () => {
        await saveRow(repo, entry);
        markLocalChange();
        if (entry.mode === 'now' && entry.background) {
          applyBackground({
            label: entry.background,
            kind: backgroundKindOf(entry.backgroundKind),
            since: entry.observedAt,
            offsetMinutes: entry.offsetMinutes,
            entryId: entry.id
          });
        }
        notifyPeers();
        return entry;
      });
    },
    [applyBackground, markLocalChange, notifyPeers, saveRow, withWriteLock]
  );

  const editExisting = useCallback(
    async (id: string, draft: LogDraft): Promise<Entry | null> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        const current = await repo.get(id);
        if (!current) throw new Error('这条记录已经不存在。');
        const next = editEntry(current, draft, deviceIdRef.current);
        if (next === current) return current;
        if (draftIsEmpty({ ...draft, items: next.items })) {
          throw new Error('记录不能留空；如果不再需要，可以删除这一条。');
        }
        await saveRow(repo, next);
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
        notifyPeers();
        return next;
      });
    },
    [applyBackground, markLocalChange, notifyPeers, saveRow, withWriteLock]
  );

  const removeExisting = useCallback(
    async (id: string): Promise<void> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      await withWriteLock(async () => {
        const current = await repo.get(id);
        if (!current) return;
        const next = deleteEntry(current, deviceIdRef.current);
        await saveRow(repo, next);
        markLocalChange();
        const active = readBackground(deviceIdRef.current);
        if (active?.entryId === id) applyBackground(null);
        notifyPeers();
      });
    },
    [applyBackground, markLocalChange, notifyPeers, saveRow, withWriteLock]
  );

  const stopBackground = useCallback(async (): Promise<Entry | null> => {
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');
    return withWriteLock(async () => {
      // localStorage is shared by tabs and acted as the cross-tab "still active"
      // flag. Re-read inside the lock so two stop buttons cannot both add a row.
      const active = readBackground(deviceIdRef.current);
      if (!active) {
        activeBackgroundRef.current = null;
        setActiveBackground(null);
        return null;
      }
      const now = new Date();
      const offsetMinutes = now.getTimezoneOffset();
      const entry = createEntry(
        {
          now,
          dayKey: dayKeyAt(now.getTime(), offsetMinutes, settingsRef.current.dayBoundaryHour),
          mode: 'cutoff',
          items: [
            `${active.kind === 'waiting' ? '结束等待' : '结束背景播放'}：${active.label}`
          ],
          note: '',
          background: null,
          location: null
        },
        deviceIdRef.current
      );
      await saveRow(repo, entry);
      markLocalChange();
      applyBackground(null);
      notifyPeers();
      return entry;
    });
  }, [applyBackground, markLocalChange, notifyPeers, saveRow, withWriteLock]);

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
        const stored = await repo.all();
        const storedLegacy = await repo.allLegacyDocuments();
        const previous = new Map(stored.map((entry) => [entry.id, entry]));
        const previousLegacy = new Map(storedLegacy.map((document) => [document.id, document]));
        const result = mergeCollections(stored, incoming);
        let added = 0;
        let updated = 0;
        for (const entry of result.entries) {
          const old = previous.get(entry.id);
          if (!old) added += 1;
          else if (stableStringify(old) !== stableStringify(entry)) updated += 1;
        }
        const legacyResult = mergeLegacyDocuments(storedLegacy, incomingLegacyDocuments);
        let legacyAdded = 0;
        let legacyUpdated = 0;
        for (const document of legacyResult.documents) {
          const old = previousLegacy.get(document.id);
          if (!old) legacyAdded += 1;
          else if (stableStringify(old) !== stableStringify(document)) legacyUpdated += 1;
        }
        if (result.changedLocal) {
          localStorage.removeItem(WRITE_KEY);
          await repo.putMany(result.entries);
          applyEntries(result.entries);
        }
        if (legacyResult.changedLocal) {
          await repo.putManyLegacyDocuments(legacyResult.documents);
          applyLegacyDocuments(legacyResult.documents);
        }
        if (result.changedLocal || legacyResult.changedLocal) {
          markLocalChange(added + updated + legacyAdded + legacyUpdated);
          notifyPeers();
        }
        return {
          added,
          updated,
          conflicts: result.conflicts,
          legacyAdded,
          legacyUpdated
        };
      });
    },
    [applyEntries, applyLegacyDocuments, markLocalChange, notifyPeers, withWriteLock]
  );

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
      const preferenceResult = applyImportedPreferences(backup.preferences);
      return { ...merged, ...preferenceResult };
    },
    [mergeIncoming]
  );

  const importLegacyDocuments = useCallback(
    async (
      files: ImportedLegacyFile[]
    ): Promise<{ added: number; updated: number; unchanged: number; skippedRecorded: number }> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        const [stored, storedEntries] = await Promise.all([
          repo.allLegacyDocuments(),
          repo.all()
        ]);
        const recordedDays = storedEntries
          .filter((entry) => entry.deletedAt === null)
          .map((entry) => entry.dayKey);
        const plan = planLegacyImport(stored, files, Date.now(), recordedDays);
        const touched = [...plan.additions, ...plan.updates];
        if (touched.length) {
          await repo.putManyLegacyDocuments(plan.next);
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
    [applyLegacyDocuments, markLocalChange, notifyPeers, withWriteLock]
  );

  const removeLegacyDocument = useCallback(
    async (id: string): Promise<boolean> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      return withWriteLock(async () => {
        const stored = await repo.allLegacyDocuments();
        const current = stored.find((document) => document.id === id);
        if (!current || current.deletedAt) return false;
        const deletedAt = Date.now();
        const next = stored.map((document) =>
          document.id === id
            ? { ...document, deletedAt, importedAt: deletedAt }
            : document
        );
        await repo.putManyLegacyDocuments(next.filter((document) => document.id === id));
        applyLegacyDocuments(next);
        markLocalChange();
        notifyPeers();
        return true;
      });
    },
    [applyLegacyDocuments, markLocalChange, notifyPeers, withWriteLock]
  );

  const runSync = useCallback(async (): Promise<SyncResult> => {
    if (syncingRef.current) throw new Error('正在同步，请稍候。');
    if (!navigator.onLine) throw new Error('现在离线。记录仍保存在本机，联网后再同步。');
    const clientId = settingsRef.current.googleClientId.trim();
    if (!clientId) throw new Error('还没有配置 Google OAuth 客户端 ID。');
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');

    syncingRef.current = true;
    setSyncing(true);
    setSyncError(null);
    setSyncWarnings([]);
    const startVersion = localVersionRef.current;
    const startPendingSaves = readPendingSaves(localStorage);
    try {
      let token = tokenRef.current;
      if (!token) {
        const grant = await fetchDriveAccessToken(clientId);
        token = grant.accessToken;
        tokenRef.current = token;
        storeSessionToken(token, grant.expiresIn, clientId);
      }
      setConnected(true);
      failedAutoSyncRef.current = null;
      const remote = new GoogleDriveRemote(token, settingsRef.current.driveFolderName.trim() || 'Lifelog 同步');
      let result: SyncResult;
      try {
        result = await synchronizeSnapshots(entriesRef.current, deviceIdRef.current, remote, {
          deviceName: settingsRef.current.deviceName,
          localLegacyDocuments: legacyDocumentsRef.current,
          onMerged: (merged, mergedLegacyDocuments) => withWriteLock(async () => {
            localStorage.removeItem(WRITE_KEY);
            const combined = await repo.mergeSnapshot(merged, mergedLegacyDocuments);
            applyEntries(combined.entries);
            applyLegacyDocuments(combined.legacyDocuments);
            if (combined.changed) notifyPeers();
            return combined;
          })
        });
      } catch (error) {
        if (error instanceof DriveRequestError && error.status === 401) {
          tokenRef.current = null;
          try {
            sessionStorage.removeItem(TOKEN_KEY);
          } catch {
            // The token is already forgotten in memory.
          }
          setConnected(false);
        }
        throw error;
      }

      setSyncWarnings(result.warnings);
      if (!result.uploaded) {
        const message = `已合并其他设备的记录，但上传本机快照失败：${result.uploadError ?? '未知错误'}`;
        setSyncError(message);
        throw new Error(message);
      }
      const stamp = Date.now();
      updateSettings({ lastSyncAt: stamp, lastSyncDevices: result.devices });
      // Everything uploaded is aligned with Drive. Saves made while this sync
      // was running stay pending, so they can trigger the next sync at the
      // configured frequency.
      const remaining = Math.max(0, readPendingSaves(localStorage) - startPendingSaves);
      setPendingSaves(remaining);
      if (localVersionRef.current === startVersion && remaining === 0) setDirtyFlag(false);
      failedAutoSyncRef.current = null;
      setLastSyncSummary(
        `已同步 ${result.fileCount} 个设备快照 · ${result.conflicts ? `保留 ${result.conflicts} 处并行修改` : '没有冲突'}`
      );
      return result;
    } catch (error) {
      setSyncError(errorText(error));
      throw error;
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [applyEntries, applyLegacyDocuments, setDirtyFlag, setPendingSaves, updateSettings, notifyPeers, withWriteLock]);

  const syncWithDrive = useCallback(async (): Promise<SyncResult> => {
    if (!navigator.locks) return runSync();
    return navigator.locks.request('lifelog-drive-sync', { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('其他页面正在同步，请稍候。');
      return runSync();
    });
  }, [runSync]);

  useEffect(() => {
    if (!ready || !connected || !online || !dirty || syncing) return;
    if (!syncDue(pendingSaves, settings.syncEveryRecords)) return;
    const signature = `${pendingSaves}:${localVersion}:${settings.syncEveryRecords}`;
    if (failedAutoSyncRef.current === signature) return;
    const timer = window.setTimeout(() => {
      void syncWithDrive().catch(() => {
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
      if (document.visibilityState === 'hidden') return;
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
      void syncWithDrive().catch(() => undefined);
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

  return {
    entries,
    legacyDocuments: legacyDocuments.filter((document) => !document.deletedAt),
    allLegacyDocuments: legacyDocuments,
    ready,
    storageError,
    deviceId,
    settings,
    updateSettings,
    addEntry,
    editExisting,
    removeExisting,
    activeBackground,
    stopBackground,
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
