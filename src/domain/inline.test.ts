import { describe, expect, it } from 'vitest';
import {
  classifyLinkDestination,
  formatMarkdownLink,
  normalizeLinkInput,
  tokenizeInline
} from './inline';

describe('inline Markdown links', () => {
  it('keeps unmatched brackets literal without hiding markup or links on later lines', () => {
    const prefix = '['.repeat(16000);
    expect(tokenizeInline(prefix + '**重点**\n[][附件](<assets/a b.pdf>)')).toEqual([
      { type: 'text', text: prefix },
      { type: 'strong', text: '重点' },
      { type: 'text', text: '\n[]' },
      { type: 'link', text: '附件', destination: 'assets/a b.pdf', kind: 'local' }
    ]);
  });

  it('preserves balanced URL parentheses and leaves excess punctuation outside the link', () => {
    const url = 'https://example.com/a(b)';
    const suffix = ')'.repeat(16000) + '。';
    expect(tokenizeInline(url + suffix)).toEqual([
      { type: 'link', text: url, destination: url, kind: 'external', bare: true },
      { type: 'text', text: suffix }
    ]);
  });

  it('recognises links, personal bracket tags and autolinks in order', () => {
    const tokens = tokenizeInline('看@[视频](https://bilibili.com/video/BV1) [淘宝] 买@[耳机](https://item.example/a)');
    expect(tokens.filter((token) => token.type === 'link').map((token) => token.text)).toEqual(['视频', '耳机']);
    expect(tokens.find((token) => token.type === 'tag')).toEqual({ type: 'tag', text: '淘宝' });
    expect(tokens.some((token) => token.type === 'text' && token.text.includes('买@'))).toBe(true);
  });

  it('keeps unsafe protocols as visible text instead of clickable destinations', () => {
    expect(classifyLinkDestination('javascript:alert(1)').kind).toBe('blocked');
    expect(classifyLinkDestination('data:text/html,hi').kind).toBe('blocked');
    expect(classifyLinkDestination('https://example.com').kind).toBe('external');
    expect(classifyLinkDestination('../assets/a.png').kind).toBe('local');
  });

  it('supports bold, inline code, angle-bracket destinations and bare URLs', () => {
    const tokens = tokenizeInline('**重点** 和 `[x](https://example.com)`，见 <https://example.com/a>，或 https://example.com/b。');
    expect(tokens.find((token) => token.type === 'strong')).toEqual({ type: 'strong', text: '重点' });
    expect(tokens.find((token) => token.type === 'code')).toEqual({ type: 'code', text: '[x](https://example.com)' });
    expect(tokens.filter((token) => token.type === 'link').map((token) => token.text)).toEqual([
      'https://example.com/a',
      'https://example.com/b'
    ]);
  });

  it('normalises typed destinations and rejects unsafe schemes', () => {
    expect(normalizeLinkInput('example.com/a')).toEqual({ value: 'https://example.com/a' });
    expect(normalizeLinkInput('javascript:alert(1)')).toHaveProperty('error');
    expect(normalizeLinkInput('./note.md')).toEqual({ value: './note.md' });
    expect(formatMarkdownLink('标题\n换行', 'https://example.com')).toBe('[标题 换行](https://example.com)');
  });
});
