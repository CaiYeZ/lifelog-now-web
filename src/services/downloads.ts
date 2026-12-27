import type { Entry } from '../domain/types';
import { generateMarkdownFiles, type MarkdownFile } from '../domain/markdown';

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
  const { default: JSZip } = await import('jszip');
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

export interface DirectoryWritable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

export interface DirectoryFileHandle {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<DirectoryWritable>;
}

export interface DirectoryHandle {
  getFileHandle(name: string, options: { create: boolean }): Promise<DirectoryFileHandle>;
}

type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle>;

export interface MarkdownDirectoryPlan {
  directory: DirectoryHandle;
  files: MarkdownFile[];
  originalConflicts: Map<string, string>;
  total: number;
  missing: string[];
  identical: string[];
  conflicting: string[];
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'NotFoundError'
  );
}

export function supportsDirectoryExport(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker === 'function';
}

/** Read-only comparison before any browser folder export is allowed to write. */
export async function planMarkdownExport(
  entries: Entry[],
  directory: DirectoryHandle
): Promise<MarkdownDirectoryPlan> {
  const files = generateMarkdownFiles(entries);
  const plan: MarkdownDirectoryPlan = {
    directory,
    files,
    originalConflicts: new Map(),
    total: files.length,
    missing: [],
    identical: [],
    conflicting: []
  };
  for (const file of files) {
    try {
      const handle = await directory.getFileHandle(file.filename, { create: false });
      const existing = await (await handle.getFile()).text();
      if (existing === file.content) plan.identical.push(file.filename);
      else {
        plan.conflicting.push(file.filename);
        plan.originalConflicts.set(file.filename, existing);
      }
    } catch (error) {
      if (isNotFound(error)) plan.missing.push(file.filename);
      else throw error;
    }
  }
  return plan;
}

export interface MarkdownDirectoryWriteResult {
  written: number;
  unchanged: number;
  skipped: number;
}

/**
 * Write only what the user has seen in the plan. Different existing files are
 * skipped unless `overwriteConflicts` is explicitly true.
 */
export async function writeMarkdownExport(
  plan: MarkdownDirectoryPlan,
  options: { overwriteConflicts?: boolean } = {}
): Promise<MarkdownDirectoryWriteResult> {
  const missing = new Set(plan.missing);
  const result: MarkdownDirectoryWriteResult = { written: 0, unchanged: 0, skipped: 0 };
  for (const file of plan.files) {
    let handle: DirectoryFileHandle | null = null;
    let existing: string | undefined;
    try {
      handle = await plan.directory.getFileHandle(file.filename, { create: false });
      existing = await (await handle.getFile()).text();
    } catch (error) {
      if (!isNotFound(error)) throw error;
      handle = null;
    }
    if (existing === file.content) {
      result.unchanged += 1;
      continue;
    }
    // Consent covers only the exact conflict shown during review.
    const allowed = existing === undefined
      ? missing.has(file.filename)
      : options.overwriteConflicts && plan.originalConflicts.get(file.filename) === existing;
    if (!allowed) {
      result.skipped += 1;
      continue;
    }
    const target = handle ?? await plan.directory.getFileHandle(file.filename, { create: true });
    const writable = await target.createWritable();
    await writable.write(file.content);
    await writable.close();
    result.written += 1;
  }
  return result;
}

export async function chooseMarkdownDirectory(): Promise<DirectoryHandle | null> {
  const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  if (!picker) return null;
  return picker({ mode: 'readwrite' });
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
