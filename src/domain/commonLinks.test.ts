import { describe, expect, it } from 'vitest';
import {
  addCommonLink,
  parseStoredCommonLinks,
  prepareCommonLink,
  removeCommonLink,
  updateCommonLink
} from './commonLinks';

describe('user-saved common links', () => {
  it('normalises a web address and derives a readable label from its host', () => {
    expect(prepareCommonLink({ label: '', url: 'example.com/docs' })).toEqual({
      label: 'example.com',
      url: 'https://example.com/docs'
    });
    expect(prepareCommonLink({ label: '站内', url: './note.md' })).toHaveProperty('error');
    expect(prepareCommonLink({ label: '坏', url: 'javascript:alert(1)' })).toHaveProperty('error');
  });

  it('adds, de-duplicates and removes links without touching other shortcuts', () => {
    const added = addCommonLink([], { label: '文档', url: 'https://example.com/docs' });
    if ('error' in added) throw new Error(added.error);
    expect(added.links[0]).toMatchObject({ label: '文档', url: 'https://example.com/docs' });
    expect(addCommonLink(added.links, { label: '又一个', url: 'https://example.com/docs' })).toHaveProperty('error');
    expect(removeCommonLink(added.links, added.link.id)).toEqual([]);
  });

  it('restores valid saved links and ignores malformed entries', () => {
    const stored = parseStoredCommonLinks(JSON.stringify([
      { id: 'a', label: 'Example', url: 'https://example.com/a' },
      { id: 'b', label: '重复', url: 'https://example.com/a' },
      { id: 'c', label: '危险', url: 'javascript:alert(1)' },
      { id: 'd', label: '相对', url: './note.md' }
    ]));
    expect(stored).toEqual([{ id: 'a', label: 'Example', url: 'https://example.com/a' }]);
    expect(parseStoredCommonLinks('not json')).toEqual([]);
  });

  it('updates an existing link in place and rejects a duplicate address from another entry', () => {
    const first = addCommonLink([], { label: '文档', url: 'https://example.com/docs' });
    if ('error' in first) throw new Error(first.error);
    const second = addCommonLink(first.links, { label: '另一页', url: 'https://example.com/other' });
    if ('error' in second) throw new Error(second.error);
    const id = first.link.id;
    const updated = updateCommonLink(second.links, id, {
      label: '新版文档',
      url: 'example.com/docs-new'
    });
    if ('error' in updated) throw new Error(updated.error);
    expect(updated.link).toMatchObject({
      id,
      label: '新版文档',
      url: 'https://example.com/docs-new'
    });
    expect(updated.links[0].id).toBe(id);
    expect(updateCommonLink(updated.links, id, {
      label: '重复',
      url: 'https://example.com/other'
    })).toHaveProperty('error');
    expect(updateCommonLink(updated.links, 'missing', {
      label: 'x', url: 'https://example.com'
    })).toHaveProperty('error');
  });
});
