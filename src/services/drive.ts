import { InvalidBackupError, makeSyncSnapshot, parseSyncSnapshot } from '../domain/backup';
import { mergeLegacyDocuments } from '../domain/legacy';
import { mergeCollections } from '../domain/merge';
import { applyImportedPreferences, readPortablePreferences } from '../domain/preferences';
import type { Entry, LegacyDocument, PortablePreferences, SyncDeviceInfo } from '../domain/types';

export interface RemoteFile {
  id: string;
  name: string;
  modifiedTime?: string;
  folderId?: string;
  version?: string;
  sha256Checksum?: string;
  appProperties?: { lifelog?: string };
}

/** The sync algorithm depends only on this tiny interface, making it testable without Google. */
export interface SnapshotRemote {
  listSnapshots(): Promise<RemoteFile[]>;
  download(id: string): Promise<string>;
  upload(name: string, content: string, existingId?: string): Promise<RemoteFile>;
}

export interface SyncResult {
  entries: Entry[];
  legacyDocuments: LegacyDocument[];
  changedLocal: boolean;
  conflicts: number;
  uploaded: boolean;
  fileCount: number;
  warnings: string[];
  partialMessage?: string;
  uploadError?: string;
  devices: SyncDeviceInfo[];
  /** Number of quick items and common links merged from peer snapshots into local preferences. */
  preferencesAdded: { quickItemsAdded: number; commonLinksAdded: number };
}

export function snapshotName(deviceId: string): string {
  return `lifelog-device-${deviceId}.json`;
}

const SYNC_PREFIX = 'lifelog-device-';

function peerKey(file: RemoteFile): string | undefined {
  const { folderId, id, name, version, sha256Checksum } = file;
  if (!folderId || !id || typeof version !== 'string' || !/^[1-9]\d*$/.test(version) ||
      typeof sha256Checksum !== 'string' || !/^[a-f0-9]{64}$/.test(sha256Checksum)) return;
  return JSON.stringify([folderId, id, name, version, sha256Checksum]);
}

async function matchesChecksum(raw: string, expected?: string): Promise<boolean> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === expected;
  } catch {
    return false; // Without Web Crypto, keep downloading normally.
  }
}

/**
 * Offline capture never calls this. When online, each device only overwrites its own
 * snapshot file. Entries from every device are merged by revision, keeping conflicts.
 */
export async function synchronizeSnapshots(
  localEntries: Entry[],
  deviceId: string,
  remote: SnapshotRemote,
  options: {
    /** One browser authorization and target only. Never persisted. */
    peerCache?: Map<string, string>;
    now?: number;
    deviceName?: string;
    localLegacyDocuments?: LegacyDocument[];
    /** Local preferences to embed in this device's snapshot. */
    localPreferences?: PortablePreferences;
    /** Return the latest local data (it may have grown while downloading). */
    onMerged?: (
      entries: Entry[],
      legacyDocuments: LegacyDocument[]
    ) => Promise<Entry[] | { entries: Entry[]; legacyDocuments: LegacyDocument[] } | void>;
  } = {}
): Promise<SyncResult> {
  // Consume the previous batch. Only a complete, durably merged sync seeds the next.
  const cache = options.onMerged && options.peerCache;
  const previous = new Map(cache);
  cache?.clear();
  const next = new Map<string, string>();
  let remainingChars = 4_000_000;
  const files = await remote.listSnapshots();
  let merged = localEntries;
  let mergedLegacyDocuments = options.localLegacyDocuments ?? [];
  let changedLocal = false;
  let conflicts = 0;
  const warnings: string[] = [];
  const devices = new Map<string, SyncDeviceInfo>();
  let ownFile: RemoteFile | undefined;
  const ownName = snapshotName(deviceId);
  /** Preferences collected from peer snapshots (not from this device). */
  const peerPreferences: PortablePreferences[] = [];

  for (const file of files) {
    const key = cache && file.name !== ownName ? peerKey(file) : undefined;
    const cached = key ? previous.get(key) : undefined;
    let raw: string;
    try {
      raw = cached ?? await remote.download(file.id);
    } catch (error) {
      if (file.name === ownName || (error instanceof DriveRequestError && error.status === 401)) throw error;
      warnings.push(`${file.name} 读取失败，已跳过：${errorMessage(error)}`);
      continue;
    }
    // Older clients created metadata first. Only repair a truly empty
    // placeholder marked by this app, never malformed nonempty backups.
    if (file.name === ownName && raw === '' && file.appProperties?.lifelog === 'sync-device-v1') {
      ownFile ??= file;
      continue;
    }
    let parsed;
    try {
      parsed = parseSyncSnapshot(JSON.parse(raw));
    } catch (error) {
      if (file.name === ownName) {
        throw new InvalidBackupError(
          `本机的云端快照无法读取，已停止以免覆盖：${errorMessage(error)}`
        );
      }
      warnings.push(`${file.name} 格式无法识别，已跳过`);
      continue;
    }
    // A file can change between listing and download. Never associate mismatched bytes.
    if (key && parsed.deviceId !== deviceId && snapshotName(parsed.deviceId) === file.name &&
        next.size < 16 && raw.length <= remainingChars &&
        (cached !== undefined || await matchesChecksum(raw, file.sha256Checksum))) {
      next.set(key, raw);
      remainingChars -= raw.length;
    }
    if (file.name === ownName) ownFile = file;
    devices.set(parsed.deviceId, {
      deviceId: parsed.deviceId,
      deviceName: parsed.deviceName ?? null,
      generatedAt: parsed.generatedAt,
      isCurrent: parsed.deviceId === deviceId
    });
    // Collect preferences from every peer (not from this device's own snapshot).
    if (parsed.deviceId !== deviceId && parsed.preferences) {
      peerPreferences.push(parsed.preferences);
    }
    const result = mergeCollections(merged, parsed.entries);
    merged = result.entries;
    changedLocal ||= result.changedLocal;
    conflicts += result.conflicts;
    const legacyResult = mergeLegacyDocuments(mergedLegacyDocuments, parsed.legacyDocuments);
    mergedLegacyDocuments = legacyResult.documents;
    changedLocal ||= legacyResult.changedLocal;
  }

  if (options.onMerged) {
    const latest = await options.onMerged(merged, mergedLegacyDocuments);
    if (Array.isArray(latest)) {
      merged = latest;
    } else if (latest) {
      merged = latest.entries;
      mergedLegacyDocuments = latest.legacyDocuments;
    }
  }

  // Merge peer preferences (quick items / common links / platforms) additively.
  // Device-local display choices (timeline order, background kind) stay as they are.
  let preferencesAdded: { quickItemsAdded: number; commonLinksAdded: number } = {
    quickItemsAdded: 0,
    commonLinksAdded: 0
  };
  let uploadPreferences = options.localPreferences;
  for (const peerPrefs of peerPreferences) {
    try {
      const current = readPortablePreferences();
      const counts = applyImportedPreferences({
        ...peerPrefs,
        captureTimelineOrder: current.captureTimelineOrder,
        backgroundKind: current.backgroundKind
      });
      preferencesAdded = {
        quickItemsAdded: preferencesAdded.quickItemsAdded + counts.quickItemsAdded,
        commonLinksAdded: preferencesAdded.commonLinksAdded + counts.commonLinksAdded
      };
      uploadPreferences = readPortablePreferences();
    } catch {
      // localStorage may be unavailable; preferences are non-critical, keep going.
    }
  }

  const syncTime = options.now ?? Date.now();
  const snapshot = makeSyncSnapshot(
    merged,
    deviceId,
    syncTime,
    mergedLegacyDocuments,
    options.deviceName ?? null,
    uploadPreferences
  );
  devices.set(deviceId, {
    deviceId,
    deviceName: snapshot.deviceName ?? null,
    generatedAt: syncTime,
    isCurrent: true
  });
  const deviceList = [...devices.values()].sort((a, b) =>
    Number(b.isCurrent) - Number(a.isCurrent) ||
    b.generatedAt - a.generatedAt ||
    a.deviceId.localeCompare(b.deviceId)
  );
  try {
    await remote.upload(ownName, JSON.stringify(snapshot), ownFile?.id);
    if (cache && !warnings.length) next.forEach((raw, key) => cache.set(key, raw));
    return {
      entries: merged,
      legacyDocuments: mergedLegacyDocuments,
      changedLocal,
      conflicts,
      uploaded: true,
      partialMessage: warnings.length
        ? `部分同步：本机快照已上传，${warnings.length} 份快照未合并。请检查提示后重试。`
        : undefined,
      fileCount: files.length,
      warnings,
      devices: deviceList,
      preferencesAdded
    };
  } catch (error) {
    // Let the caller discard expired credentials, just as for list/download.
    if (error instanceof DriveRequestError && error.status === 401) throw error;
    return {
      entries: merged,
      legacyDocuments: mergedLegacyDocuments,
      changedLocal,
      conflicts,
      uploaded: false,
      fileCount: files.length,
      warnings,
      uploadError: errorMessage(error),
      devices: deviceList,
      preferencesAdded
    };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DriveRequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'DriveRequestError';
  }
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Minimal Google Drive v3 adapter. OAuth uses the non-sensitive `drive.file` scope, so the
 * app can only see files it created, never the rest of the user's Drive or Obsidian vault.
 */
export class GoogleDriveRemote implements SnapshotRemote {
  private folderId: string | null = null;

  constructor(
    private readonly accessToken: string,
    private readonly folderName = 'Lifelog 同步',
    private readonly fetchImpl: FetchLike = fetch.bind(globalThis)
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.accessToken}`, ...extra };
  }

  private async check(response: Response, action: string): Promise<Response> {
    if (response.ok) return response;
    let detail = '';
    try {
      const data = (await response.json()) as { error?: { message?: string } };
      detail = data.error?.message ? `：${data.error.message}` : '';
    } catch {
      // The response was not JSON; the status code is still useful.
    }
    if (response.status === 401) {
      throw new DriveRequestError(`Google Drive 登录已过期，请重新连接${detail}`, 401);
    }
    throw new DriveRequestError(`${action}失败（${response.status}）${detail}`, response.status);
  }

  private async findFolder(): Promise<string | null> {
    const query = [
      "mimeType = 'application/vnd.google-apps.folder'",
      `name = '${escapeQueryValue(this.folderName)}'`,
      'trashed = false'
    ].join(' and ');
    const params = new URLSearchParams({
      q: query,
      spaces: 'drive',
      fields: 'files(id,name,modifiedTime)',
      pageSize: '10'
    });
    const response = await this.check(
      await this.fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
        cache: 'no-store', headers: this.headers()
      }),
      '查找同步文件夹'
    );
    const data = (await response.json()) as { files?: RemoteFile[] };
    return data.files?.[0]?.id ?? null;
  }

  async ensureFolder(): Promise<string> {
    if (this.folderId) return this.folderId;
    let id = await this.findFolder();
    if (!id) {
      const response = await this.check(
        await this.fetchImpl('https://www.googleapis.com/drive/v3/files?fields=id,name', {
          method: 'POST',
          headers: this.headers({ 'Content-Type': 'application/json; charset=UTF-8' }),
          body: JSON.stringify({
            name: this.folderName,
            mimeType: 'application/vnd.google-apps.folder',
            appProperties: { lifelog: 'sync-folder-v1' }
          })
        }),
        '创建同步文件夹'
      );
      const data = (await response.json()) as { id?: string };
      if (!data.id) throw new DriveRequestError('Google Drive 没有返回文件夹 ID', 500);
      id = data.id;
    }
    this.folderId = id;
    return id;
  }

  async listSnapshots(): Promise<RemoteFile[]> {
    const folderId = await this.ensureFolder();
    const files: RemoteFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
        spaces: 'drive',
        fields: 'nextPageToken,files(id,name,modifiedTime,appProperties,version,sha256Checksum)',
        pageSize: '1000'
      });
      if (pageToken) params.set('pageToken', pageToken);
      const response = await this.check(
        await this.fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
          cache: 'no-store', headers: this.headers()
        }),
        '读取同步目录'
      );
      const data = (await response.json()) as {
        files?: RemoteFile[];
        nextPageToken?: string;
      };
      for (const file of data.files ?? []) {
        if (file.name.startsWith(SYNC_PREFIX) && file.name.endsWith('.json')) files.push({ ...file, folderId });
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
    return files;
  }

  // One remote per sync. Bound the total delay even with many failed files.
  private readonly downloadDelays = [500, 1500];

  download(id: string): Promise<string> {
    return this.retryTransient(() => this.downloadOnce(id), this.downloadDelays);
  }

  private async retryTransient<T>(request: () => Promise<T>, delays: number[]): Promise<T> {
    const offline = () => globalThis.navigator?.onLine === false;
    for (;;) {
      try {
        return await request();
      } catch (error) {
        const transient = error instanceof TypeError || (error instanceof DriveRequestError &&
          [408, 429, 500, 502, 503, 504].includes(error.status));
        if (!transient || offline()) throw error;
        const delay = delays.shift();
        if (delay === undefined) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        if (offline()) throw error;
      }
    }
  }

  private async downloadOnce(id: string): Promise<string> {
    const response = await this.check(
      await this.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {
        cache: 'no-store', headers: this.headers()
      }),
      '下载同步快照'
    );
    return response.text();
  }

  async upload(name: string, content: string, existingId?: string): Promise<RemoteFile> {
    const id = existingId;
    if (!id) {
      const folderId = await this.ensureFolder();
      const boundary = 'lifelog-' + crypto.randomUUID();
      const metadata = {
        name, parents: [folderId], mimeType: 'application/json',
        appProperties: { lifelog: 'sync-device-v1' }
      };
      const part = (json: string) =>
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n`;
      const response = await this.check(
        await this.fetchImpl('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime', {
          method: 'POST',
          headers: this.headers({ 'Content-Type': `multipart/related; boundary=${boundary}` }),
          body: part(JSON.stringify(metadata)) + part(content) + `--${boundary}--\r\n`
        }),
        '创建同步快照'
      );
      return (await response.json()) as RemoteFile;
    }
    // Only replace the same file with the same bytes under the current sync
    // lock. A lost POST response does not prove that creation failed.
    const updated = await this.retryTransient(async () => this.check(
      await this.fetchImpl(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media&fields=id,name,modifiedTime`,
        {
          method: 'PATCH',
          headers: this.headers({ 'Content-Type': 'application/json; charset=UTF-8' }),
          body: content
        }
      ),
      '上传同步快照'
    ), [1000, 2000]);
    return (await updated.json()) as RemoteFile;
  }
}

export interface DriveAccessGrant {
  accessToken: string;
  expiresIn: number;
}

export async function fetchDriveAccessToken(clientId: string): Promise<DriveAccessGrant> {
  if (!clientId.trim()) throw new Error('请先填写 Google OAuth 客户端 ID。');
  await loadGoogleIdentity();
  return new Promise<DriveAccessGrant>((resolve, reject) => {
    const oauth = window.google?.accounts?.oauth2;
    if (!oauth) {
      reject(new Error('Google 登录组件未能加载，请检查网络后重试。'));
      return;
    }
    const client = oauth.initTokenClient({
      client_id: clientId.trim(),
      scope: 'https://www.googleapis.com/auth/drive.file',
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(new Error(response.error_description || response.error || 'Google 未返回访问令牌。'));
          return;
        }
        resolve({
          accessToken: response.access_token,
          expiresIn:
            typeof response.expires_in === 'number' && response.expires_in > 0
              ? response.expires_in
              : 3_600
        });
      },
      error_callback: (error) => {
        reject(new Error(error.message || error.type || 'Google 授权窗口被关闭或拦截。'));
      }
    });
    client.requestAccessToken({ prompt: '' });
  });
}

let identityPromise: Promise<void> | null = null;

function loadGoogleIdentity(): Promise<void> {
  const existing = window.google?.accounts?.oauth2;
  if (existing) return Promise.resolve();
  if (identityPromise) return identityPromise;
  identityPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      identityPromise = null;
      reject(new Error('无法加载 Google 授权组件，请确认设备在线后重试。'));
    };
    document.head.append(script);
  });
  return identityPromise;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenError {
  type?: string;
  message?: string;
}

interface GoogleTokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: GoogleTokenError) => void;
          }): GoogleTokenClient;
        };
      };
    };
  }
}
