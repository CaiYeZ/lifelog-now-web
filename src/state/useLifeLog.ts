import { useCallback, useEffect, useRef, useState } from 'react';
import { LifeLogRepository } from '../data/repository';
import { parseBackupFile } from '../domain/backup';
import { createEntry, draftIsEmpty } from '../domain/entries';
import { deleteEntry, editEntry, mergeCollections, stableStringify } from '../domain/merge';
import { sortEntries } from '../domain/markdown';
import { dayKeyAt } from '../domain/time';
import type {
  ActiveBackground,
  Entry,
  LocalSettings,
  LogDraft
} from '../domain/types';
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
    lastSyncAt: null
  };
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
          : defaults.dayBoundaryHour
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
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [settings, setSettings] = useState<LocalSettings>(() => readSettings());
  const settingsRef = useRef(settings);
  const [activeBackground, setActiveBackground] = useState<ActiveBackground | null>(() =>
    readBackground(deviceId)
  );
  const activeBackgroundRef = useRef(activeBackground);
  const repositoryRef = useRef<LifeLogRepository | null>(null);

  const restoredTokenRef = useRef<string | null>(readSessionToken(settings.googleClientId));
  const [online, setOnline] = useState(() => navigator.onLine);
  const [connected, setConnected] = useState(() => Boolean(restoredTokenRef.current));
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const tokenRef = useRef<string | null>(restoredTokenRef.current);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);
  const [dirty, setDirtyState] = useState(() => localStorage.getItem(DIRTY_KEY) === '1');
  const localVersionRef = useRef(0);
  const [localVersion, setLocalVersion] = useState(0);

  const applyEntries = useCallback((next: Entry[]) => {
    const sorted = sortEntries(next);
    entriesRef.current = sorted;
    setEntries(sorted);
  }, []);

  const setDirtyFlag = useCallback((value: boolean) => {
    setDirtyState(value);
    if (value) localStorage.setItem(DIRTY_KEY, '1');
    else localStorage.removeItem(DIRTY_KEY);
  }, []);

  const markLocalChange = useCallback(() => {
    localVersionRef.current += 1;
    setLocalVersion(localVersionRef.current);
    setDirtyFlag(true);
  }, [setDirtyFlag]);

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
        repository = repo;
        const stored = await repo.all();
        if (disposed) return;
        repositoryRef.current = repo;
        applyEntries(stored);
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
  }, [applyEntries]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<LocalSettings>) => {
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
      await repo.put(entry);
      applyEntries([...entriesRef.current, entry]);
      markLocalChange();
      if (entry.mode === 'now' && entry.background) {
        applyBackground({
          label: entry.background,
          since: entry.observedAt,
          offsetMinutes: entry.offsetMinutes,
          entryId: entry.id
        });
      }
      return entry;
    },
    [applyBackground, applyEntries, markLocalChange]
  );

  const editExisting = useCallback(
    async (id: string, draft: LogDraft): Promise<Entry | null> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      const current = entriesRef.current.find((entry) => entry.id === id);
      if (!current) throw new Error('这条记录已经不存在。');
      const next = editEntry(current, draft, deviceIdRef.current);
      if (next === current) return current;
      if (draftIsEmpty({ ...draft, items: next.items })) {
        throw new Error('记录不能留空；如果不再需要，可以删除这一条。');
      }
      await repo.put(next);
      applyEntries(entriesRef.current.map((entry) => (entry.id === id ? next : entry)));
      markLocalChange();
      if (activeBackgroundRef.current?.entryId === id) {
        if (next.background) {
          applyBackground({ ...activeBackgroundRef.current, label: next.background });
        } else {
          applyBackground(null);
        }
      }
      return next;
    },
    [applyBackground, applyEntries, markLocalChange]
  );

  const removeExisting = useCallback(
    async (id: string): Promise<void> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      const current = entriesRef.current.find((entry) => entry.id === id);
      if (!current) return;
      const next = deleteEntry(current, deviceIdRef.current);
      await repo.put(next);
      applyEntries(entriesRef.current.map((entry) => (entry.id === id ? next : entry)));
      markLocalChange();
      if (activeBackgroundRef.current?.entryId === id) applyBackground(null);
    },
    [applyBackground, applyEntries, markLocalChange]
  );

  const stopBackground = useCallback(async (): Promise<Entry | null> => {
    const active = activeBackgroundRef.current;
    if (!active) return null;
    const repo = repositoryRef.current;
    if (!repo) throw new Error('本机记录库尚未准备好。');
    const now = new Date();
    const offsetMinutes = now.getTimezoneOffset();
    const entry = createEntry(
      {
        now,
        dayKey: dayKeyAt(now.getTime(), offsetMinutes, settingsRef.current.dayBoundaryHour),
        mode: 'cutoff',
        items: [`结束背景播放：${active.label}`],
        note: '',
        background: null,
        location: null
      },
      deviceIdRef.current
    );
    await repo.put(entry);
    applyEntries([...entriesRef.current, entry]);
    markLocalChange();
    applyBackground(null);
    return entry;
  }, [applyBackground, applyEntries, markLocalChange]);

  const mergeIncoming = useCallback(
    async (
      incoming: Entry[]
    ): Promise<{ added: number; updated: number; conflicts: number }> => {
      const repo = repositoryRef.current;
      if (!repo) throw new Error('本机记录库尚未准备好。');
      const previous = new Map(entriesRef.current.map((entry) => [entry.id, entry]));
      const result = mergeCollections(entriesRef.current, incoming);
      let added = 0;
      let updated = 0;
      for (const entry of result.entries) {
        const old = previous.get(entry.id);
        if (!old) added += 1;
        else if (stableStringify(old) !== stableStringify(entry)) updated += 1;
      }
      if (result.changedLocal) {
        await repo.putMany(result.entries);
        applyEntries(result.entries);
        markLocalChange();
      }
      return { added, updated, conflicts: result.conflicts };
    },
    [applyEntries, markLocalChange]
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
      return mergeIncoming(backup.entries);
    },
    [mergeIncoming]
  );

  const syncWithDrive = useCallback(async (): Promise<SyncResult> => {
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
    try {
      let token = tokenRef.current;
      if (!token) {
        const grant = await fetchDriveAccessToken(clientId);
        token = grant.accessToken;
        tokenRef.current = token;
        storeSessionToken(token, grant.expiresIn, clientId);
      }
      setConnected(true);
      const remote = new GoogleDriveRemote(token, settingsRef.current.driveFolderName.trim() || 'Lifelog 同步');
      let result: SyncResult;
      try {
        result = await synchronizeSnapshots(entriesRef.current, deviceIdRef.current, remote, {
          onMerged: async (merged) => {
            const combined = mergeCollections(merged, entriesRef.current);
            await repo.putMany(combined.entries);
            applyEntries(combined.entries);
            return combined.entries;
          }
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
      updateSettings({ lastSyncAt: stamp });
      if (localVersionRef.current === startVersion) setDirtyFlag(false);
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
  }, [applyEntries, setDirtyFlag, updateSettings]);

  useEffect(() => {
    if (!ready || !connected || !online || !dirty || syncing) return;
    const timer = window.setTimeout(() => {
      void syncWithDrive().catch(() => undefined);
    }, 1_200);
    return () => window.clearTimeout(timer);
  }, [connected, dirty, localVersion, online, ready, syncWithDrive, syncing]);

  return {
    entries,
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
    online,
    connected,
    syncing,
    syncError,
    syncWarnings,
    lastSyncSummary,
    dirty,
    syncWithDrive
  };
}

export type LifeLogApi = ReturnType<typeof useLifeLog>;
