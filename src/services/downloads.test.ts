import { describe, expect, it } from 'vitest';
import { createEntry } from '../domain/entries';
import {
  planMarkdownExport,
  writeMarkdownExport,
  type DirectoryFileHandle,
  type DirectoryHandle
} from './downloads';

function makeEntry(text: string): ReturnType<typeof createEntry> {
  return createEntry(
    {
      now: new Date(2026, 11, 25, 17, 25),
      dayKey: '2026-12-25',
      mode: 'cutoff',
      items: [text],
      note: '',
      background: null,
      location: null
    },
    'export-test'
  );
}

class MemoryDirectory implements DirectoryHandle {
  files = new Map<string, string>();
  writes = 0;

  async getFileHandle(name: string, options: { create: boolean }): Promise<DirectoryFileHandle> {
    if (!this.files.has(name) && !options.create) {
      const error = new Error('not found');
      error.name = 'NotFoundError';
      throw error;
    }
    if (!this.files.has(name)) this.files.set(name, '');
    return {
      getFile: async () => ({ text: async () => this.files.get(name) ?? '' }),
      createWritable: async () => ({
        write: async (data: string) => {
          this.writes += 1;
          this.files.set(name, data);
        },
        close: async () => undefined
      })
    };
  }
}

describe('browser folder export safety', () => {
  it('plans new, identical and conflicting files, then skips conflicts by default', async () => {
    const entries = [makeEntry('新稿')];
    const directory = new MemoryDirectory();
    const initial = await planMarkdownExport(entries, directory);
    expect(initial.missing).toEqual(['2026-12-25.md']);
    expect(initial.conflicting).toEqual([]);

    await writeMarkdownExport(initial, entries);
    expect(directory.files.get('2026-12-25.md')).toContain('新稿');
    expect(await planMarkdownExport(entries, directory)).toMatchObject({
      missing: [],
      identical: ['2026-12-25.md'],
      conflicting: []
    });

    directory.files.set('2026-12-25.md', '手写原稿\n');
    const changed = await planMarkdownExport(entries, directory);
    expect(changed.conflicting).toEqual(['2026-12-25.md']);
    const skipped = await writeMarkdownExport(changed, entries);
    expect(skipped).toEqual({ written: 0, unchanged: 0, skipped: 1 });
    expect(directory.files.get('2026-12-25.md')).toBe('手写原稿\n');

    const overwritten = await writeMarkdownExport(changed, entries, { overwriteConflicts: true });
    expect(overwritten.written).toBe(1);
    expect(directory.files.get('2026-12-25.md')).toContain('新稿');
  });
});
