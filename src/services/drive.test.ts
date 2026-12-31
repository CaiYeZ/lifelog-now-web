import { describe, expect, it, vi } from 'vitest';
import { makeSyncSnapshot } from '../domain/backup';
import { createEntry } from '../domain/entries';
import { createLegacyDocument } from '../domain/legacy';
import { editEntry } from '../domain/merge';
import { COMMON_LINKS_KEY } from '../domain/commonLinks';
import { QUICK_ITEMS_KEY } from '../domain/quickItems';
import type { Entry, PortablePreferences } from '../domain/types';
import {
  DriveRequestError,
  GoogleDriveRemote,
  snapshotName,
  synchronizeSnapshots,
  type RemoteFile,
  type SnapshotRemote
} from './drive';

describe('snapshot upload retries', () => {
  it.each([401, 403, 404])('does not retry rejected PATCH %i', async status => {
    let attempts = 0;
    const remote = new GoogleDriveRemote('mock', 'folder', async () => {
      attempts++;
      return Response.json({}, { status });
    });
    await expect(remote.upload('mine', '{}', 'id')).rejects.toMatchObject({ status });
    expect(attempts).toBe(1);
  });

  it('never replays an ambiguous create', async () => {
    let creates = 0;
    const remote = new GoogleDriveRemote('mock', 'folder', async (_, init) => {
      if (init?.method !== 'POST') return Response.json({ files: [{ id: 'folder' }] });
      creates++;
      throw new TypeError('response lost');
    });
    await expect(remote.upload('mine', '{}')).rejects.toThrow('response lost');
    expect(creates).toBe(1);
  });
});

describe('snapshot download retries', () => {
  it.each([401, 403, 404])('does not retry HTTP %i', async status => {
    let reads = 0;
    const remote = new GoogleDriveRemote('mock', 'folder', async () => {
      reads++;
      return Response.json({}, { status });
    });
    await expect(remote.download('peer')).rejects.toMatchObject({ status });
    expect(reads).toBe(1);
  });

  it('retries a failed network read', async () => {
    let reads = 0;
    const remote = new GoogleDriveRemote('mock', 'folder', async () => {
      if (++reads === 1) throw new TypeError('Failed to fetch');
      return new Response('snapshot');
    });
    await expect(remote.download('peer')).resolves.toBe('snapshot');
    expect(reads).toBe(2);
  });
});

  it('retries first upload with metadata and content in one request', async () => {
    const name = snapshotName('A');
    let attempts = 0;
    const remote = new GoogleDriveRemote('token', 'folder', async (url, init) => {
      if (String(url).includes('mimeType')) return Response.json({ files: [{ id: 'folder' }] });
      expect(String(url)).toContain('uploadType=multipart');
      expect(init?.method).toBe('POST');
      const type = new Headers(init?.headers).get('Content-Type')!;
      expect(type).toMatch(/^multipart\/related; boundary=/);
      const parts = String(init?.body).split('--' + type.split('boundary=')[1]);
      expect(parts).toHaveLength(4);
      expect(JSON.parse(parts[1].split('\r\n\r\n')[1])).toMatchObject({ name, parents: ['folder'] });
      expect(parts[2]).toContain('{"note":"中文"}');
      if (++attempts === 1) throw new Error('offline');
      return Response.json({ id: 'file', name });
    });
    await expect(remote.upload(name, '{"note":"中文"}')).rejects.toThrow('offline');
    await expect(remote.upload(name, '{"note":"中文"}')).resolves.toEqual({ id: 'file', name });
  });

  it('repairs only an empty app-marked placeholder', async () => {
    const remote = new MemoryRemote();
    const name = snapshotName('A');
    remote.files.set(name, { id: 'old', content: '' });
    await expect(synchronizeSnapshots([], 'A', remote)).rejects.toThrow('无法读取');
    remote.listSnapshots = async () => [{ id: 'old', name, appProperties: { lifelog: 'sync-device-v1' } }];
    remote.files.get(name)!.content = '{';
    await expect(synchronizeSnapshots([], 'A', remote)).rejects.toThrow('无法读取');
    remote.files.get(name)!.content = '';
    expect((await synchronizeSnapshots([], 'A', remote)).uploaded).toBe(true);
    expect(remote.files.get(name)?.id).toBe('old');
  });

class MemoryRemote implements SnapshotRemote {
  files = new Map<string, { id: string; content: string }>();
  counter = 0;
  failUpload = false;

  async listSnapshots(): Promise<RemoteFile[]> {
    return [...this.files].map(([name, file]) => ({ id: file.id, name }));
  }

  async download(id: string): Promise<string> {
    const file = [...this.files.values()].find((candidate) => candidate.id === id);
    if (!file) throw new Error('not found');
    return file.content;
  }

  async upload(name: string, content: string, existingId?: string): Promise<RemoteFile> {
    if (this.failUpload) throw new Error('network upload failed');
    const id = existingId ?? `file-${++this.counter}`;
    this.files.set(name, { id, content });
    return { id, name };
  }
}

function make(id: string, text: string, actor = 'A'): Entry {
  return {
    ...createEntry(
      {
        now: new Date(2026, 11, 25, 17, 25),
        dayKey: '2026-12-25',
        mode: 'cutoff',
        items: [text],
        note: '',
        background: null,
        location: null
      },
      actor
    ),
    id
  };
}

describe('device-snapshot synchronization', () => {
  it('carries quick items and common links through snapshots and merges peers additively', async () => {
    const remote = new MemoryRemote();
    const memory = new Map<string, string>([
      ['lifelog.captureTimelineOrder.v1', 'oldest'],
      ['lifelog.lastBackgroundKind.v1', 'waiting']
    ]);
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key)
    };
    vi.stubGlobal('window', { localStorage: storage, dispatchEvent: () => true });
    try {
      const preferences: PortablePreferences = {
        quickItems: ['跑步'],
        commonLinks: [{ id: 'l1', label: '示例', url: 'https://example.com/' }],
        captureTimelineOrder: 'newest',
        backgroundKind: 'media',
        customShoppingPlatforms: []
      };
      await synchronizeSnapshots([], 'A', remote, { localPreferences: preferences });
      const uploaded = JSON.parse(remote.files.get(snapshotName('A'))!.content);
      expect(uploaded.preferences.quickItems).toEqual(['跑步']);
      expect(uploaded.preferences.commonLinks[0].url).toBe('https://example.com/');

      const pulled = await synchronizeSnapshots([], 'B', remote);
      expect(pulled.preferencesAdded).toEqual({ quickItemsAdded: 1, commonLinksAdded: 1 });
      expect(JSON.parse(memory.get(QUICK_ITEMS_KEY)!)).toEqual(['跑步']);
      expect(JSON.parse(memory.get(COMMON_LINKS_KEY)!)[0].label).toBe('示例');
      // Device-local display choices are not overwritten by a peer snapshot.
      expect(memory.get('lifelog.captureTimelineOrder.v1')).toBe('oldest');
      expect(memory.get('lifelog.lastBackgroundKind.v1')).toBe('waiting');

      const second = await synchronizeSnapshots([], 'B', remote);
      expect(second.preferencesAdded).toEqual({ quickItemsAdded: 0, commonLinksAdded: 0 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('replays verified peers and discards the cache on changes or failed persistence', async () => {
    const remote = new MemoryRemote();
    const raw = JSON.stringify(makeSyncSnapshot([make('row', 'peer', 'B')], 'B'));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const sha256Checksum = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    const file = { folderId: 'one', id: 'peer', name: snapshotName('B'), version: '1', sha256Checksum };
    remote.listSnapshots = async () => [file];
    let reads = 0;
    remote.download = async () => { reads++; return raw; };
    const peerCache = new Map<string, string>();
    const sync = (fail = false) => synchronizeSnapshots([], 'A', remote, {
      peerCache,
      onMerged: async () => { if (fail) throw new Error('storage'); }
    });
    await sync();
    expect((await sync()).entries[0].id).toBe('row');
    expect(reads).toBe(1);
    file.version = '2';
    await sync();
    file.folderId = 'two';
    await sync();
    expect(reads).toBe(3);
    await expect(sync(true)).rejects.toThrow('storage');
    await sync();
    expect(reads).toBe(4);
    file.sha256Checksum = '0'.repeat(64);
    await sync();
    await sync();
    expect(reads).toBe(6);
  });

  it('propagates expired credentials during upload or peer download for reconnection', async () => {
    const remote = new MemoryRemote();
    const expired = new DriveRequestError('expired', 401);
    remote.upload = async () => { throw expired; };
    await expect(synchronizeSnapshots([], 'A', remote)).rejects.toBe(expired);
    remote.files.set(snapshotName('B'), { id: 'peer', content: '' });
    remote.download = async () => { throw expired; };
    remote.upload = async () => { throw new Error('unexpected upload'); };
    await expect(synchronizeSnapshots([], 'A', remote)).rejects.toBe(expired);
  });

  it('uploads a device snapshot and lets another device pull it without a server', async () => {
    const remote = new MemoryRemote();
    const a = make('a', 'A 在手机上记的');
    const first = await synchronizeSnapshots([a], 'device-A', remote);
    expect(first.uploaded).toBe(true);
    expect(remote.files.has(snapshotName('device-A'))).toBe(true);

    const pulled = await synchronizeSnapshots([], 'device-B', remote);
    expect(pulled.changedLocal).toBe(true);
    expect(pulled.entries[0].items).toEqual(['A 在手机上记的']);
    expect(remote.files.size).toBe(2);
  });

  it('reports when each device synced and the names of all participating devices', async () => {
    const remote = new MemoryRemote();
    const first = await synchronizeSnapshots([], 'device-A', remote, {
      now: 1000,
      deviceName: '书房电脑'
    });
    expect(first.devices).toEqual([
      { deviceId: 'device-A', deviceName: '书房电脑', generatedAt: 1000, isCurrent: true }
    ]);

    const second = await synchronizeSnapshots([], 'device-B', remote, {
      now: 2000,
      deviceName: '随身手机'
    });
    expect(second.devices).toEqual([
      { deviceId: 'device-B', deviceName: '随身手机', generatedAt: 2000, isCurrent: true },
      { deviceId: 'device-A', deviceName: '书房电脑', generatedAt: 1000, isCurrent: false }
    ]);
    const uploaded = JSON.parse(remote.files.get(snapshotName('device-B'))!.content);
    expect(uploaded.deviceName).toBe('随身手机');
  });

  it('each device only overwrites its own file and both converge after a real conflict', async () => {
    const remote = new MemoryRemote();
    const original = make('shared', '原稿');
    await synchronizeSnapshots([original], 'A', remote);
    const pulledB = await synchronizeSnapshots([], 'B', remote);

    const changedByA = editEntry(original, {
      mode: 'cutoff',
      items: ['A 在电脑上改'],
      note: '',
      background: null,
      location: null
    }, 'A', 3000);
    const changedByB = editEntry(pulledB.entries[0], {
      mode: 'cutoff',
      items: ['B 在手机上改'],
      note: '',
      background: null,
      location: null
    }, 'B', 3000);
    const aId = remote.files.get(snapshotName('A'))!.id;
    const bId = remote.files.get(snapshotName('B'))!.id;
    await synchronizeSnapshots([changedByB], 'B', remote);
    expect(remote.files.get(snapshotName('B'))!.id).toBe(bId);

    const mergedA = await synchronizeSnapshots([changedByA], 'A', remote);
    expect(mergedA.conflicts).toBe(1);
    expect(mergedA.entries[0].history.length).toBeGreaterThanOrEqual(2);
    const allTexts = [
      mergedA.entries[0].items.join(''),
      ...mergedA.entries[0].history.flatMap((revision) => revision.items)
    ];
    expect(allTexts).toContain('A 在电脑上改');
    expect(allTexts).toContain('B 在手机上改');
    expect(remote.files.get(snapshotName('A'))!.id).toBe(aId);

    const mergedB = await synchronizeSnapshots(mergedA.entries, 'B', remote);
    expect(JSON.stringify(mergedB.entries)).toBe(JSON.stringify(mergedA.entries));
  });

  it('persists merged records before upload and includes local writes made during sync', async () => {
    const remote = new MemoryRemote();
    const first = make('first', '来自 A');
    await synchronizeSnapshots([first], 'A', remote);
    const duringSync = make('second', '同步途中新写的');
    let latest: Entry[] = [];
    const result = await synchronizeSnapshots([], 'B', remote, {
      onMerged: async (merged) => {
        latest = [...merged, duringSync];
        return latest;
      }
    });
    expect(result.entries).toHaveLength(2);
    expect(result.changedLocal).toBe(true);
    const uploaded = JSON.parse(remote.files.get(snapshotName('B'))!.content);
    expect(uploaded.entries.map((entry: Entry) => entry.id).sort()).toEqual(['first', 'second']);
  });

  it('returns pulled records even if uploading this device snapshot fails', async () => {
    const remote = new MemoryRemote();
    const entry = make('remote', '另一台设备');
    await synchronizeSnapshots([entry], 'A', remote);
    remote.failUpload = true;
    const result = await synchronizeSnapshots([], 'B', remote);
    expect(result.uploaded).toBe(false);
    expect(result.uploadError).toContain('network upload failed');
    expect(result.entries).toHaveLength(1);
  });

  it('skips another device’s unreadable file with a warning instead of crashing', async () => {
    const remote = new MemoryRemote();
    remote.files.set('lifelog-device-broken.json', { id: 'bad', content: '{broken' });
    const local = make('ok', '本机仍可同步');
    const result = await synchronizeSnapshots([local], 'A', remote);
    expect(result.uploaded).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.entries[0].items).toEqual(['本机仍可同步']);
  });

  it('discards the entire corrupt peer snapshot and never overwrites a corrupt local snapshot', async () => {
    const remote = new MemoryRemote();
    const local = make('local', '本机原文');
    const rows = [make('first', '不可部分导入'), { ...local, rev: 1e100 }];
    remote.files.set(snapshotName('B'), { id: 'peer', content: JSON.stringify(makeSyncSnapshot(rows, 'B')) });
    const result = await synchronizeSnapshots([local], 'A', remote);
    expect(result.warnings).toHaveLength(1);
    expect(result.entries).toEqual([local]);
    const content = JSON.stringify(makeSyncSnapshot(rows, 'A'));
    remote.files.set(snapshotName('A'), { id: 'own', content });
    await expect(synchronizeSnapshots([local], 'A', remote)).rejects.toThrow('已停止以免覆盖');
    expect(remote.files.get(snapshotName('A'))?.content).toBe(content);
  });

  it('refuses to overwrite this device’s own corrupt snapshot', async () => {
    const remote = new MemoryRemote();
    remote.files.set(snapshotName('A'), { id: 'own', content: 'not json' });
    await expect(synchronizeSnapshots([], 'A', remote)).rejects.toThrow('已停止以免覆盖');
    expect(remote.files.get(snapshotName('A'))!.content).toBe('not json');
  });

  it('carries read-only manuscripts through the same device snapshots', async () => {
    const remote = new MemoryRemote();
    const legacy = createLegacyDocument(
      {
        dayKey: '2026-12-24',
        sourcePath: '2026-12/2026-12-24.md',
        content: '@某地\n\n**12:30–12:50**\n\n- 原文保留\n'
      },
      1000
    );
    const pushed = await synchronizeSnapshots([], 'A', remote, {
      localLegacyDocuments: [legacy]
    });
    expect(pushed.legacyDocuments).toHaveLength(1);
    const uploaded = JSON.parse(remote.files.get(snapshotName('A'))!.content);
    expect(uploaded.legacyDocuments[0].content).toContain('12:30–12:50');

    const pulled = await synchronizeSnapshots([], 'B', remote);
    expect(pulled.changedLocal).toBe(true);
    expect(pulled.legacyDocuments[0].contentHash).toBe(legacy.contentHash);
  });
});

describe('Google Drive REST adapter', () => {
  it('uses the narrow drive.file token, creates a dedicated folder and updates only named files', async () => {
    const calls: { url: string; method: string; authorization: string | null }[] = [];
    const fetchMock = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = init?.headers as Record<string, string>;
      calls.push({ url, method, authorization: headers.Authorization });
      if (url.includes('/drive/v3/files?') && method === 'GET' && url.includes('mimeType')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (url.includes('/drive/v3/files?fields=id,name') && method === 'POST' && !url.includes('upload')) {
        return new Response(JSON.stringify({ id: 'folder-1', name: 'Lifelog 同步' }), { status: 200 });
      }
      if (url.includes('/drive/v3/files?') && method === 'GET' && url.includes('folder-1')) {
        return new Response(JSON.stringify({ files: [{ id: 'f1', name: 'lifelog-device-A.json' }, { id: 'x', name: 'other.txt' }] }), { status: 200 });
      }
      if (url.includes('upload/drive/v3/files/f1') && method === 'PATCH') {
        return new Response(JSON.stringify({ id: 'f1', name: 'lifelog-device-A.json' }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: 'unexpected request' } }), { status: 500 });
    };
    const remote = new GoogleDriveRemote('token-123', 'Lifelog 同步', fetchMock);
    const listed = await remote.listSnapshots();
    expect(listed).toEqual([{ folderId: 'folder-1', id: 'f1', name: 'lifelog-device-A.json' }]);
    await remote.upload('lifelog-device-A.json', '{"ok":true}', 'f1');
    expect(calls.every((call) => call.authorization === 'Bearer token-123')).toBe(true);
    expect(
      calls.some((call) => {
        const query = new URL(call.url).searchParams.get('q') ?? '';
        return query.includes("mimeType = 'application/vnd.google-apps.folder'");
      })
    ).toBe(true);
    expect(calls.some((call) => call.method === 'PATCH' && call.url.includes('uploadType=media'))).toBe(true);
    expect(calls.every((call) => !call.url.includes('googleapis.com/auth'))).toBe(true);
  });

  it('maps an expired token to an explicit reconnection error', async () => {
    const fetchMock = async () => new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), { status: 401 });
    const remote = new GoogleDriveRemote('expired', 'Lifelog 同步', fetchMock);
    await expect(remote.listSnapshots()).rejects.toMatchObject({
      name: 'DriveRequestError',
      status: 401
    });
    try {
      await remote.listSnapshots();
    } catch (error) {
      expect(error).toBeInstanceOf(DriveRequestError);
      expect((error as Error).message).toContain('重新连接');
    }
  });

  it('follows nextPageToken until all device snapshots are listed', async () => {
    const fetchMock = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const query = url.searchParams.get('q') ?? '';
      if (query.includes('mimeType')) {
        return new Response(JSON.stringify({ files: [{ id: 'shared-folder', name: 'Lifelog 同步' }] }), { status: 200 });
      }
      if (!url.searchParams.get('pageToken')) {
        return new Response(
          JSON.stringify({
            files: [{ id: 'f1', name: 'lifelog-device-A.json' }],
            nextPageToken: 'next-page'
          }),
          { status: 200 }
        );
      }
      expect(url.searchParams.get('pageToken')).toBe('next-page');
      return new Response(
        JSON.stringify({ files: [{ id: 'f2', name: 'lifelog-device-B.json' }] }),
        { status: 200 }
      );
    };
    const remote = new GoogleDriveRemote('token', 'Lifelog 同步', fetchMock);
    expect((await remote.listSnapshots()).map((file) => file.id)).toEqual(['f1', 'f2']);
  });
});
