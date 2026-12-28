import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { backgroundStopId, createEntry } from '../domain/entries';
import { changedRows, deleteEntry, editEntry, mergeCollections, sameRevision } from '../domain/merge';
import { mergeLegacyDocuments, planLegacyImport, type ImportedLegacyFile, type LegacyImportBase } from '../domain/legacy';
import type { ActiveBackground, Entry, LegacyDocument, LogDraft } from '../domain/types';

interface LifeLogSchema extends DBSchema {
  entries: {
    key: string;
    value: Entry;
  };
  legacyDocuments: {
    key: string;
    value: LegacyDocument;
  };
}

export class LifeLogRepository {
  private constructor(
    private readonly db: IDBPDatabase<LifeLogSchema>,
    private readonly dbName: string
  ) {}

  static async open(name = 'lifelog-now'): Promise<LifeLogRepository> {
    const db = await openDB<LifeLogSchema>(name, 2, {
      upgrade(database, oldVersion) {
        if (!database.objectStoreNames.contains('entries')) {
          database.createObjectStore('entries', { keyPath: 'id' });
        }
        if (oldVersion < 2 && !database.objectStoreNames.contains('legacyDocuments')) {
          database.createObjectStore('legacyDocuments', { keyPath: 'id' });
        }
      }
    });
    return new LifeLogRepository(db, name);
  }

  async exportSnapshot() {
    const tx = this.db.transaction(['entries', 'legacyDocuments'], 'readonly');
    const [entries, legacyDocuments] = await Promise.all([
      tx.objectStore('entries').getAll(),
      tx.objectStore('legacyDocuments').getAll(),
      tx.done
    ]);
    return { entries, legacyDocuments };
  }

  async all(): Promise<Entry[]> {
    return this.db.getAll('entries');
  }

  async get(id: string): Promise<Entry | undefined> {
    return this.db.get('entries', id);
  }

  async insertEntry(entry: Entry): Promise<void> {
    try {
      await this.db.add('entries', entry);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'ConstraintError') {
        throw new Error('这份草稿已经保存，请核对今日记录。');
      }
      throw error;
    }
  }

  async put(entry: Entry): Promise<void> {
    await this.db.put('entries', entry);
  }

  async finishBackground(
    active: ActiveBackground,
    at: Pick<Entry, 'observedAt' | 'offsetMinutes' | 'dayKey'>,
    deviceId: string
  ): Promise<Entry | null> {
    const tx = this.db.transaction('entries', 'readwrite');
    const id = backgroundStopId(active);
    // Even an edited or later deleted cutoff means this start has already ended.
    if (await tx.store.getKey(id)) return null;
    const source = active.entryId ? await tx.store.get(active.entryId) : undefined;
    if (active.entryId && (!source || source.deletedAt !== null || !source.background)) return null;
    const label = source?.background ?? active.label;
    const kind = source ? source.backgroundKind : active.kind;
    const entry = createEntry({
      observedAt: at.observedAt, dayKey: at.dayKey, mode: 'cutoff',
      items: [(kind === 'waiting' ? '结束等待：' : '结束背景播放：') + label],
      note: '', background: null, location: null
    }, deviceId);
    entry.id = id;
    entry.offsetMinutes = at.offsetMinutes;
    await Promise.all([tx.store.add(entry), tx.done]);
    return entry;
  }

  // Keep the comparison and write atomic even when Web Locks are unavailable.
  editIfCurrent(base: Entry, draft: LogDraft, deviceId: string): Promise<Entry | null> {
    return this.changeIfCurrent(base, draft, deviceId);
  }

  deleteIfCurrent(base: Entry, deviceId: string): Promise<Entry | null> {
    return this.changeIfCurrent(base, null, deviceId);
  }

  private async changeIfCurrent(base: Entry, draft: LogDraft | null, deviceId: string): Promise<Entry | null> {
    const tx = this.db.transaction('entries', 'readwrite');
    const current = await tx.store.get(base.id);
    if (!current || current.deletedAt !== null) {
      if (!draft) return null;
      throw new Error('这条记录已删除。请先复制草稿，再取消修改。');
    }
    if (!sameRevision(base, current)) {
      if (!draft) throw new Error('这条记录已更新，请核对后重新确认删除。');
      throw new Error('这条记录已更新。请先复制草稿，再取消修改并重新打开最新版。');
    }
    // A sync may have added history without changing the current revision.
    const next = draft ? editEntry(current, draft, deviceId) : deleteEntry(current, deviceId);
    if (next === current) return null;
    await Promise.all([tx.store.put(next), tx.done]);
    return next;
  }

  async putMany(entries: Entry[]): Promise<void> {
    if (!entries.length) return;
    const tx = this.db.transaction('entries', 'readwrite');
    await Promise.all([...entries.map((entry) => tx.store.put(entry)), tx.done]);
  }

  async deleteLegacyIfCurrent(base: LegacyDocument): Promise<LegacyDocument[] | null> {
    const tx = this.db.transaction('legacyDocuments', 'readwrite');
    const current = await tx.store.get(base.id);
    if (!current || current.deletedAt != null) return null;
    if (current.importedAt !== base.importedAt || current.content !== base.content ||
        current.sourcePath !== base.sourcePath || current.contentHash !== base.contentHash) {
      throw new Error('历史原稿已更新，请核对后重新确认删除。');
    }
    const deletedAt = Date.now();
    await tx.store.put({ ...current, deletedAt, importedAt: deletedAt });
    const documents = await tx.store.getAll();
    await tx.done;
    return documents;
  }

  // Date eligibility, preview validation and writes must share one transaction.
  async importLegacyIfCurrent(files: ImportedLegacyFile[], expected: LegacyImportBase) {
    const tx = this.db.transaction(['entries', 'legacyDocuments'], 'readwrite');
    const docs = tx.objectStore('legacyDocuments');
    const [entries, stored] = await Promise.all([tx.objectStore('entries').getAll(), docs.getAll()]);
    const recorded = entries.filter(row => row.deletedAt === null).map(row => row.dayKey);
    const plan = planLegacyImport(stored, files, Date.now(), recorded);
    if (plan.base.size !== expected.size) return null;
    for (const [id, current] of plan.base) {
      const before = expected.get(id);
      if (before === undefined || before?.importedAt !== current?.importedAt ||
          before?.content !== current?.content || before?.contentHash !== current?.contentHash ||
          before?.sourcePath !== current?.sourcePath || before?.deletedAt !== current?.deletedAt) {
        return null;
      }
    }
    // Rebuild from stored documents to retain any history added by a sync.
    const writes = [tx.done] as Promise<unknown>[];
    try {
      for (const doc of [...plan.additions, ...plan.updates]) writes.push(docs.put(doc));
    } catch (error) {
      tx.abort();
      await Promise.allSettled(writes);
      throw error;
    }
    await Promise.all(writes);
    return plan;
  }

  async allLegacyDocuments(): Promise<LegacyDocument[]> {
    return this.db.getAll('legacyDocuments');
  }

  async putManyLegacyDocuments(documents: LegacyDocument[]): Promise<void> {
    if (!documents.length) return;
    const tx = this.db.transaction('legacyDocuments', 'readwrite');
    await Promise.all([
      ...documents.map((document) => tx.store.put(document)),
      tx.done
    ]);
  }

  // Read and merge inside one transaction, including on browsers without Web Locks.
  async mergeSnapshot(incoming: Entry[], legacy: LegacyDocument[]) {
    const tx = this.db.transaction(['entries', 'legacyDocuments'], 'readwrite');
    const rows = tx.objectStore('entries');
    const docs = tx.objectStore('legacyDocuments');
    const [stored, manuscripts] = await Promise.all([rows.getAll(), docs.getAll()]);
    const merged = mergeCollections(stored, incoming);
    const combined = mergeLegacyDocuments(manuscripts, legacy);
    const changes = merged.changes;
    const legacyChanges = changedRows(manuscripts, combined.documents);
    // A synchronous put error (e.g. invalid data) would otherwise leave
    // earlier queued writes free to commit, despite the failed import.
    const pending: Promise<unknown>[] = [tx.done];
    try {
      for (const row of changes.rows) pending.push(rows.put(row));
      for (const doc of legacyChanges.rows) pending.push(docs.put(doc));
    } catch (error) {
      tx.abort();
      await Promise.allSettled(pending);
      throw error;
    }
    await Promise.all(pending);
    return {
      entries: merged.entries,
      legacyDocuments: combined.documents,
      changed: changes.rows.length + legacyChanges.rows.length > 0,
      summary: {
        added: changes.added,
        updated: changes.updated,
        conflicts: merged.conflicts,
        legacyAdded: legacyChanges.added,
        legacyUpdated: legacyChanges.updated
      }
    };
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(['entries', 'legacyDocuments'], 'readwrite');
    await Promise.all([
      tx.objectStore('entries').clear(),
      tx.objectStore('legacyDocuments').clear(),
      tx.done
    ]);
  }

  async destroy(): Promise<void> {
    this.db.close();
    await indexedDB.deleteDatabase(this.dbName);
  }

  close(): void {
    this.db.close();
  }
}
