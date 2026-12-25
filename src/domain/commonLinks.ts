import { classifyLinkDestination, normalizeLinkInput } from './inline';

export const COMMON_LINKS_KEY = 'lifelog.commonLinks.v1';
export const MAX_COMMON_LINKS = 30;
const MAX_LABEL_LENGTH = 60;

export interface CommonLink {
  id: string;
  label: string;
  url: string;
}

function cleanLabel(raw: string): string {
  return raw
    .replace(/[\[\]\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL_LENGTH);
}

function defaultLabel(url: string): string {
  if (/^mailto:/i.test(url)) return url.slice(7).split('?')[0] || url;
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || url;
  } catch {
    return url;
  }
}

/** Common links are launchers, so only web/mail destinations are accepted. */
export function prepareCommonLink(input: { label: string; url: string }):
  | { label: string; url: string }
  | { error: string } {
  const normalized = normalizeLinkInput(input.url);
  if ('error' in normalized) return normalized;
  const classified = classifyLinkDestination(normalized.value);
  if (classified.kind !== 'external' && classified.kind !== 'mailto') {
    return { error: '常用链接只支持 http/https 网页或 mailto 邮箱地址。' };
  }
  return {
    label: cleanLabel(input.label) || defaultLabel(classified.destination),
    url: classified.destination
  };
}

export function addCommonLink(
  links: CommonLink[],
  input: { label: string; url: string }
): { links: CommonLink[]; link: CommonLink } | { error: string } {
  const prepared = prepareCommonLink(input);
  if ('error' in prepared) return prepared;
  if (links.some((link) => link.url.toLowerCase() === prepared.url.toLowerCase())) {
    return { error: '这个地址已经保存在常用链接里，可以直接点选。' };
  }
  if (links.length >= MAX_COMMON_LINKS) {
    return { error: `常用链接最多保留 ${MAX_COMMON_LINKS} 个，可以先删掉不常用的。` };
  }
  const link: CommonLink = {
    id: `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
    ...prepared
  };
  return { links: [...links, link], link };
}

export function updateCommonLink(
  links: CommonLink[],
  id: string,
  input: { label: string; url: string }
): { links: CommonLink[]; link: CommonLink } | { error: string } {
  const existing = links.find((link) => link.id === id);
  if (!existing) return { error: '这个常用链接已经不存在，可能已被删除。' };
  const prepared = prepareCommonLink(input);
  if ('error' in prepared) return prepared;
  if (
    links.some(
      (link) => link.id !== id && link.url.toLowerCase() === prepared.url.toLowerCase()
    )
  ) {
    return { error: '另一个常用链接已经使用了这个地址。' };
  }
  const link: CommonLink = { ...existing, ...prepared };
  return {
    links: links.map((candidate) => (candidate.id === id ? link : candidate)),
    link
  };
}

export function removeCommonLink(links: CommonLink[], id: string): CommonLink[] {
  return links.filter((link) => link.id !== id);
}

export function parseStoredCommonLinks(raw: string | null): CommonLink[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const links: CommonLink[] = [];
    for (const value of parsed) {
      if (!value || typeof value !== 'object') continue;
      const candidate = value as Partial<CommonLink>;
      if (typeof candidate.id !== 'string' || typeof candidate.label !== 'string' || typeof candidate.url !== 'string') continue;
      const prepared = prepareCommonLink({ label: candidate.label, url: candidate.url });
      if ('error' in prepared) continue;
      if (links.some((link) => link.url.toLowerCase() === prepared.url.toLowerCase())) continue;
      links.push({ id: candidate.id, ...prepared });
      if (links.length >= MAX_COMMON_LINKS) break;
    }
    return links;
  } catch {
    return [];
  }
}
