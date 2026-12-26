import { describe, expect, it } from 'vitest';
import { createEntry } from './entries';
import {
  formatPurchaseLine,
  normalizePurchaseAmount,
  normalizeQuantitySuffix,
  shoppingPlatformStats
} from './shopping';

function entry(items: string[], actor = 'device'): ReturnType<typeof createEntry> {
  return createEntry(
    {
      now: new Date(2026, 11, 25, 17, 25),
      dayKey: '2026-12-25',
      mode: 'cutoff',
      items,
      note: '',
      background: null,
      location: null
    },
    actor
  );
}

describe('shopping shorthand', () => {
  it('ranks known platforms by purchase use without treating recipients as platforms', () => {
    const stats = shoppingPlatformStats([
      entry(['[淘宝]{某店} 买@牙刷', '[京东] 买@纸巾', '[礼物] [朋友] [Steam] 买@游戏']),
      entry(['[闲鱼] 卖@旧键盘'])
    ]);
    expect(stats.find((stat) => stat.name === 'Steam')?.count).toBe(1);
    expect(stats.find((stat) => stat.name === '淘宝')?.count).toBe(1);
    expect(stats.find((stat) => stat.name === '朋友')).toBeUndefined();
  });

  it('writes the existing textual convention and keeps quantities flexible', () => {
    expect(normalizeQuantitySuffix('2')).toBe('x2');
    expect(normalizeQuantitySuffix('× 100')).toBe('x100');
    expect(normalizeQuantitySuffix('500g')).toBe('(500g)');
    expect(normalizeQuantitySuffix('(2件)')).toBe('(2件)');
    expect(formatPurchaseLine({ platform: '淘宝', product: '牙刷', quantity: '2' })).toEqual({
      line: '[淘宝] 买@牙刷x2'
    });
    expect(formatPurchaseLine({ platform: '', product: '牙刷' })).toHaveProperty('error');
  });

  it('writes amounts in the original Lifelogs (¥amount) style after quantity', () => {
    expect(normalizePurchaseAmount('19.9')).toEqual({ value: '19.9' });
    expect(normalizePurchaseAmount(' ¥ 0018.80 元 ')).toEqual({ value: '18.80' });
    expect(normalizePurchaseAmount('')).toEqual({ value: '' });
    expect(normalizePurchaseAmount('十二')).toHaveProperty('error');
    expect(normalizePurchaseAmount('12.345')).toHaveProperty('error');
    expect(formatPurchaseLine({
      platform: '京东',
      product: '牙膏',
      quantity: '2',
      amount: '18.80'
    })).toEqual({ line: '[京东] 买@牙膏x2(¥18.80)' });
    expect(formatPurchaseLine({
      platform: '淘宝',
      product: '洗衣液',
      amount: '99'
    })).toEqual({ line: '[淘宝] 买@洗衣液(¥99)' });
    expect(formatPurchaseLine({
      platform: '淘宝',
      product: '洗衣液',
      amount: 'abc'
    })).toHaveProperty('error');
  });
});
