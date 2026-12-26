import type { Entry } from './types';

export const DEFAULT_SHOPPING_PLATFORMS = [
  '淘宝',
  'Steam',
  '京东',
  '拼多多',
  '1688',
  '淘宝闪购',
  '闲鱼'
] as const;

export interface PlatformStat {
  name: string;
  count: number;
  lastSeen: number;
}

/**
 * Count platforms only when they already look like the user's `[平台] 买@…`
 * convention. Arbitrary bracketed words are never guessed to be shops.
 */
export function shoppingPlatformStats(
  entries: Entry[],
  customPlatforms: string[] = []
): PlatformStat[] {
  const candidates = new Set<string>([...DEFAULT_SHOPPING_PLATFORMS, ...customPlatforms]);
  const stats = new Map<string, PlatformStat>(
    [...candidates].filter(Boolean).map((name) => [name, { name, count: 0, lastSeen: 0 }])
  );
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue;
    for (const item of entry.items) {
      if (!item.includes('买@')) continue;
      for (const match of item.matchAll(/\[([^\]\n]+)\](?!\()/g)) {
        const stat = stats.get(match[1]);
        if (!stat) continue;
        stat.count += 1;
        stat.lastSeen = Math.max(stat.lastSeen, entry.observedAt);
      }
    }
  }
  const defaultOrder = new Map<string, number>(
    [...DEFAULT_SHOPPING_PLATFORMS, ...customPlatforms].map((name, index) => [name, index])
  );
  return [...stats.values()].sort(
    (a, b) =>
      b.count - a.count ||
      b.lastSeen - a.lastSeen ||
      (defaultOrder.get(a.name) ?? 999) - (defaultOrder.get(b.name) ?? 999) ||
      a.name.localeCompare(b.name, 'zh-CN')
  );
}

export function normalizeQuantitySuffix(quantity: string): string {
  const value = quantity.replace(/\s+/g, ' ').trim();
  if (!value) return '';
  if (/^\d+(?:\.\d+)?$/.test(value)) return `x${value}`;
  const compact = /^[x×*]\s*(\d+(?:\.\d+)?)$/i.exec(value);
  if (compact) return `x${compact[1]}`;
  if (/^[（(].*[）)]$/.test(value)) return value;
  return `(${value})`;
}

/**
 * The Lifelogs convention puts the amount right after the product/qty:
 * `买@商品x2(¥18.80)`. Keep the user's decimal precision (9.9 and 9.90 are
 * both valid in the original manuscript) and always write the ¥ sign.
 */
export function normalizePurchaseAmount(amount: string): { value: string } | { error: string } {
  const compact = amount
    .trim()
    .replace(/^[¥￥]\s*/, '')
    .replace(/\s*元$/, '')
    .replace(/[\s,，]/g, '');
  if (!compact) return { value: '' };
  if (!/^\d+(?:\.\d{1,2})?$/.test(compact)) {
    return { error: '金额请写成数字，例如 19.9 或 19.90（最多两位小数）。' };
  }
  const numeric = Number(compact);
  if (!Number.isFinite(numeric) || numeric > 9_999_999.99) {
    return { error: '金额过大，请检查后再填。' };
  }
  const [whole, fraction] = compact.split('.');
  const normalizedWhole = whole.replace(/^0+(?=\d)/, '');
  return { value: fraction === undefined ? normalizedWhole : `${normalizedWhole}.${fraction}` };
}

export function formatPurchaseLine(input: {
  platform: string;
  product: string;
  quantity?: string;
  amount?: string;
}): { line: string } | { error: string } {
  const platform = input.platform.replace(/[\s[\]{}()]/g, '').trim();
  const product = input.product.replace(/\s+/g, ' ').trim();
  if (!platform) return { error: '请先选择或填写购物平台。' };
  if (!product) return { error: '请填写买了什么。' };
  const amount = normalizePurchaseAmount(input.amount ?? '');
  if ('error' in amount) return amount;
  const suffix = normalizeQuantitySuffix(input.quantity ?? '');
  const amountSuffix = amount.value ? `(¥${amount.value})` : '';
  return { line: `[${platform}] 买@${product}${suffix}${amountSuffix}` };
}
