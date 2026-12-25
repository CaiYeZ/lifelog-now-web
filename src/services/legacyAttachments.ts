import type { LegacyFolderHandle } from './legacyFolder';

interface AttachmentFileHandle {
  getFile(): Promise<File>;
}

interface AttachmentDirectoryHandle extends LegacyFolderHandle {
  getDirectoryHandle(name: string, options: { create: boolean }): Promise<AttachmentDirectoryHandle>;
  getFileHandle(name: string, options: { create: boolean }): Promise<AttachmentFileHandle>;
}

let rememberedRoot: AttachmentDirectoryHandle | null = null;

/** Register the read-only picker handle for this session; files are never written. */
export function rememberLegacyFolder(handle: LegacyFolderHandle): void {
  rememberedRoot = handle as AttachmentDirectoryHandle;
}

export function hasRememberedLegacyFolder(): boolean {
  return rememberedRoot !== null;
}

export function forgetRememberedLegacyFolder(): void {
  rememberedRoot = null;
}

/**
 * Resolve a Markdown-relative path against the manuscript's original path.
 * Returns null if the path escapes the selected Lifelogs folder.
 */
export function relativeAttachmentParts(sourcePath: string, target: string): string[] | null {
  let value = target.trim();
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1);
  value = value.split('#')[0].split('?')[0].replace(/\\/g, '/');
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep the literal path if it is not percent-encoded.
  }
  if (!value) return null;
  const sourceParts = sourcePath.replace(/\\/g, '/').split('/').filter(Boolean);
  const parts = value.startsWith('/') ? [] : sourceParts.slice(0, -1);
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.length ? parts : null;
}

export class LegacyAttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyAttachmentError';
  }
}

export async function resolveLegacyAttachment(sourcePath: string, target: string): Promise<File> {
  if (!rememberedRoot) {
    throw new LegacyAttachmentError('这份附件还没有读取权限。请到「设置 → 历史原稿」重新选择一次 Lifelogs 文件夹。');
  }
  const parts = relativeAttachmentParts(sourcePath, target);
  if (!parts) throw new LegacyAttachmentError('这个相对链接指向 Lifelogs 文件夹之外，不能打开。');
  try {
    let directory = rememberedRoot;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: false });
    }
    const handle = await directory.getFileHandle(parts[parts.length - 1], { create: false });
    return await handle.getFile();
  } catch {
    throw new LegacyAttachmentError('在原 Lifelogs 文件夹里没有找到这个附件。它可能已被移动，或文件夹选择不完整。');
  }
}
