import { describe, expect, it } from 'vitest';
import { applyTyporaSmartDashes } from './typography';

describe('Typora Smart Dashes display', () => {
  it('turns two hyphens into an en dash and three into an em dash', () => {
    expect(applyTyporaSmartDashes('早上7:00--8:00，等等---还有一件事')).toBe(
      '早上7:00–8:00，等等—还有一件事'
    );
  });

  it('leaves single hyphens and longer runs in a predictable Typora-style sequence', () => {
    expect(applyTyporaSmartDashes('a-b')).toBe('a-b');
    expect(applyTyporaSmartDashes('----')).toBe('—-');
    expect(applyTyporaSmartDashes('------')).toBe('——');
    expect(applyTyporaSmartDashes('没有连字符')).toBe('没有连字符');
  });
});
