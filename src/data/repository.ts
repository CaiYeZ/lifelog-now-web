import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Entry } from '../domain/types';

interface LifeLogSchema extends DBSchema {
  entries: {
    key: string;
    value: Entry;
  };
}

export class LifeLogRepository {
  private constructor(
    private readonly db: IDBPDatabase<LifeLogSchema>,
    private readonly dbName: string
  ) {}

  static async open(name = 'lifelog-now'): Promise<LifeLogRepository> {
    const db = await openDB<LifeLogSchema>(name, 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains('entries')) {
          database.createObjectStore('entries', { keyPath: 'id' });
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

  async clear(): Promise<void> {
    await this.db.clear('entries');
  }

  async destroy(): Promise<void> {
    this.db.close();
    await indexedDB.deleteDatabase(this.dbName);
  }

  close(): void {
    this.db.close();
  }
}
