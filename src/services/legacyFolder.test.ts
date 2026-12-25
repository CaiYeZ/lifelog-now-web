import { describe, expect, it } from 'vitest';
import { readLegacyFolder, type LegacyFolderHandle } from './legacyFolder';

function file(name: string, text: string) {
  return {
    kind: 'file' as const,
    name,
    content: text,
    // Like a real FileSystemFileHandle, this method needs its receiver. The
    // previous bare-callback call failed Chromium with "Illegal invocation".
    async getFile() {
      if (this.kind !== 'file' || typeof this.content !== 'string') {
        throw new TypeError('Illegal invocation');
      }
      return { text: async () => this.content };
    }
  };
}

describe('Lifelogs folder reader', () => {
  it('reads root and YYYY-MM date logs but ignores unrelated notes and folders', async () => {
    const children = new Map<string, ReturnType<typeof file>[]>([
      ['2026-12', [
        file('2026-12-24.md', '**08:00 截止**\n\n- 月目录原稿'),
        file('随手记.md', '不应导入')
      ]],
      ['assets', [file('2026-12-25.md', '不应读取附件夹')]]
    ]);
    const folder = {
      async *values() {
        yield file('2026-12-25.md', '**09:00 截止**\n\n- 根目录原稿');
        yield file('README.md', '不应导入');
        yield { kind: 'directory' as const, name: '2026-12' };
        yield { kind: 'directory' as const, name: 'assets' };
      },
      async getDirectoryHandle(name: string) {
        return {
          async *values() {
            for (const entry of children.get(name) ?? []) yield entry;
          }
        };
      }
    } as unknown as LegacyFolderHandle;
    const files = await readLegacyFolder(folder);
    expect(files.map((entry) => entry.dayKey)).toEqual(['2026-12-24', '2026-12-25']);
    expect(files[0].sourcePath).toBe('2026-12/2026-12-24.md');
    expect(files[1].content).toContain('根目录原稿');
    expect(files.some((entry) => entry.content.includes('不应'))).toBe(false);
  });
});
