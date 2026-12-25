import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Entry, LegacyDocument } from '../domain/types';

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

  async all(): Promise<Entry[]> {
    return this.db.getAll('entries');
  }

  async get(id: string): Promise<Entry | undefined> {
    return this.db.get('entries', id);
  }

  async put(entry: Entry): Promise<void> {
    await this.db.put('entries', structuredClone(entry));
  }

  async putMany(entries: Entry[]): Promise<void> {
    if (!entries.length) return;
    const tx = this.db.transaction('entries', 'readwrite');
    await Promise.all([...entries.map((entry) => tx.store.put(structuredClone(entry))), tx.done]);
  }

  async allLegacyDocuments(): Promise<LegacyDocument[]> {
    return this.db.getAll('legacyDocuments');
  }

  async putManyLegacyDocuments(documents: LegacyDocument[]): Promise<void> {
    if (!documents.length) return;
    const tx = this.db.transaction('legacyDocuments', 'readwrite');
    await Promise.all([
      ...documents.map((document) => tx.store.put(structuredClone(document))),
      tx.done
    ]);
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
