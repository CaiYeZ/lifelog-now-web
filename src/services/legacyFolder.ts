import { DAILY_LOG_FILENAME, type ImportedLegacyFile } from '../domain/legacy';

interface ReadableFile {
  text(): Promise<string>;
}

interface LegacyDirectoryEntry {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<ReadableFile>;
}

export interface LegacyFolderHandle {
  values(): AsyncIterable<LegacyDirectoryEntry>;
}

export async function chooseLegacyFolder(): Promise<LegacyFolderHandle | null> {
  const picker = (window as unknown as {
    showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<LegacyFolderHandle>;
  }).showDirectoryPicker;
  if (!picker) return null;
  return picker({ mode: 'read' });
}

/**
 * Lifelogs in the existing vault live either beside the year-month folders or
 * inside a YYYY-MM folder. Only those two places are scanned; unrelated notes
 * and attachments (assets/, CET-4/, .typora/) are deliberately ignored.
 */
export async function readLegacyFolder(handle: LegacyFolderHandle): Promise<ImportedLegacyFile[]> {
  const byDay = new Map<string, ImportedLegacyFile>();
  const readFile = async (entry: LegacyDirectoryEntry, folder: string) => {
    const match = DAILY_LOG_FILENAME.exec(entry.name);
    if (!match) return;
    const dayKey = match[1];
    if (byDay.has(dayKey)) return;
    if (!entry.getFile) return;
    // Keep `this` bound to the FileSystemFileHandle. Passing `entry.getFile`
    // around as a bare callback makes Chromium throw "Illegal invocation".
    const file = await entry.getFile();
    const text = await file.text();
    byDay.set(dayKey, {
      dayKey,
      sourcePath: folder ? `${folder}/${entry.name}` : entry.name,
      content: text
    });
  };

  const monthFolders: { folder: string; entries: LegacyDirectoryEntry[] }[] = [];
  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && entry.getFile) {
      await readFile(entry, '');
    } else if (entry.kind === 'directory' && /^\d{4}-\d{2}$/.test(entry.name)) {
      monthFolders.push({ folder: entry.name, entries: [] });
    }
  }
  monthFolders.sort((a, b) => a.folder.localeCompare(b.folder));
  for (const month of monthFolders) {
    const directory = handle as unknown as {
      getDirectoryHandle?: (name: string, options: { create: boolean }) => Promise<LegacyFolderHandle>;
    };
    if (!directory.getDirectoryHandle) continue;
    const child = await directory.getDirectoryHandle(month.folder, { create: false });
    for await (const entry of child.values()) {
      if (entry.kind === 'file' && entry.getFile) {
        await readFile(entry, month.folder);
      }
    }
  }
  return [...byDay.values()].sort((a, b) => a.dayKey.localeCompare(b.dayKey));
}
