import JSZip from 'jszip';
import type { Entry } from '../domain/types';
import { generateMarkdownFiles } from '../domain/markdown';

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

export function downloadBackup(backup: { exportedAt: number } & object, dateLabel: string): void {
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  downloadBlob(blob, `lifelog-backup-${dateLabel}.json`);
}

export async function buildMarkdownArchive(entries: Entry[]): Promise<Blob> {
  const files = generateMarkdownFiles(entries);
  const zip = new JSZip();
  for (const file of files) zip.file(file.filename, file.content);
  if (!files.length) {
    zip.file(
      '还没有日志.md',
      '# 还没有可导出的日志\n\n先在「此刻」里记下一条，再来生成 Markdown。\n'
    );
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

interface DirectoryWritable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface DirectoryFileHandle {
  createWritable(): Promise<DirectoryWritable>;
}

interface DirectoryHandle {
  getFileHandle(name: string, options: { create: boolean }): Promise<DirectoryFileHandle>;
}

type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle>;

export function supportsDirectoryExport(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker === 'function';
}

/**
 * Explicit user chooses the target directory. The app never silently writes into the
 * original Lifelogs folder; the settings UI recommends a separate preview directory.
 */
export async function exportMarkdownToDirectory(entries: Entry[]): Promise<number | null> {
  const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  if (!picker) return null;
  const directory = await picker({ mode: 'readwrite' });
  const files = generateMarkdownFiles(entries);
  for (const file of files) {
    const handle = await directory.getFileHandle(file.filename, { create: true });
    const writable = await handle.createWritable();
    await writable.write(file.content);
    await writable.close();
  }
  return files.length;
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}
