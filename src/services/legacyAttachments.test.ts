import { describe, expect, it } from 'vitest';
import { relativeAttachmentParts } from './legacyAttachments';

describe('legacy relative attachment paths', () => {
  it('resolves relative to the date file folder regardless of current page', () => {
    expect(relativeAttachmentParts('2026-12/2026-12-24.md', './assets/pic.png')).toEqual([
      '2026-12', 'assets', 'pic.png'
    ]);
    expect(relativeAttachmentParts('2026-12-24.md', './assets/pic.png')).toEqual(['assets', 'pic.png']);
    expect(relativeAttachmentParts('2026-12/2026-12-24.md', '<../assets/我的 图.png>')).toEqual([
      'assets', '我的 图.png'
    ]);
    expect(relativeAttachmentParts('2026-12/2026-12-24.md', 'note.md#part')).toEqual([
      '2026-12', 'note.md'
    ]);
  });

  it('refuses paths that escape the selected Lifelogs root', () => {
    expect(relativeAttachmentParts('2026-12/2026-12-24.md', '../../../secret.txt')).toBeNull();
    expect(relativeAttachmentParts('2026-12-24.md', '')).toBeNull();
  });
});
