import { openDB, type DBSchema } from 'idb';
import { newId } from '../domain/entries';

interface LockDatabase extends DBSchema {
  locks: { key: string; value: { owner: string; expires: number } };
}

const name = 'lifelog-drive-sync';
const busy = '其他页面正在同步，请稍候。';
const lifetime = 120_000;

export interface SyncLease {
  signal: AbortSignal;
  check(): void;
}

// Only browsers without Web Locks need this small, separate database. Never
// hold a transaction on the journal while waiting for OAuth or the network.
export async function withDriveLease<T>(task: (lease: SyncLease) => Promise<T>): Promise<T> {
  const db = await openDB<LockDatabase>('lifelog-sync-locks', 1, {
    upgrade(database) { database.createObjectStore('locks'); }
  });
  const owner = newId();
  const controller = new AbortController();
  let expires = 0;
  const check = () => {
    if (controller.signal.aborted || Date.now() >= expires) {
      controller.abort();
      throw new Error('同步已超时，待同步记录仍保留，请重试。');
    }
  };

  async function change(action: 'claim' | 'renew' | 'release') {
    const tx = db.transaction('locks', 'readwrite');
    const current = await tx.store.get(name);
    const now = Date.now();
    if (action === 'claim' && current && current.expires > now) return false;
    if (action !== 'claim' && current?.owner !== owner) return false;
    if (action === 'release') {
      await Promise.all([tx.store.delete(name), tx.done]);
    } else {
      if (action === 'renew' && now >= expires) return false;
      const until = now + lifetime;
      await Promise.all([tx.store.put({ owner, expires: until }, name), tx.done]);
      expires = until;
    }
    return true;
  }

  try {
    if (!await change('claim')) throw new Error(busy);
    const timer = setInterval(() => {
      void change('renew').then(ok => { if (!ok) controller.abort(); }, () => controller.abort());
    }, lifetime / 4);
    try {
      check();
      return await task({ signal: controller.signal, check });
    } finally {
      clearInterval(timer);
      // A failed release expires on its own. Never mask the upload outcome.
      await change('release').catch(() => undefined);
    }
  } finally {
    db.close();
  }
}

export async function withDriveSyncLock<T>(task: (lease?: SyncLease) => Promise<T>): Promise<T> {
  if (!navigator.locks?.request) return withDriveLease(task);
  return navigator.locks.request(name, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error(busy);
    return task();
  });
}
