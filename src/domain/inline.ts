export type InlineLinkKind = 'external' | 'mailto' | 'local' | 'blocked';

export interface InlineLinkToken {
  type: 'link';
  text: string;
  destination: string;
  kind: InlineLinkKind;
  /** True for autolinks/bare URLs whose visible label is the destination itself. */
  bare?: boolean;
}

export interface InlineTextToken {
  type: 'text' | 'tag' | 'strong' | 'code';
  text: string;
}

export type InlineToken = InlineLinkToken | InlineTextToken;

export function classifyLinkDestination(raw: string): {
  destination: string;
  kind: InlineLinkKind;
} {
  let destination = raw.trim();
  if (destination.startsWith('<') && destination.endsWith('>')) {
    destination = destination.slice(1, -1).trim();
  }
  if (/[\u0000-\u001f\u007f]/.test(destination)) {
    return { destination, kind: 'blocked' };
  }
  if (/^https?:\/\//i.test(destination)) {
    try {
      const parsed = new URL(destination);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { destination: parsed.href, kind: 'external' };
      }
    } catch {
      // Fall through: malformed URLs are never made clickable.
    }
    return { destination, kind: 'blocked' };
  }
  if (/^mailto:/i.test(destination)) {
    return { destination, kind: 'mailto' };
  }
  // A scheme we do not allow includes javascript:, data:, file:, vbscript:.
  if (/^[a-z][a-z0-9+.-]*:/i.test(destination)) {
    return { destination, kind: 'blocked' };
  }
  return { destination, kind: 'local' };
}

const INLINE_PATTERN =
  /\[([^\]\n]+)\]\((<[^>\n]+>|[^\s)\n]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)|<((?:https?:\/\/|mailto:)[^>\s]+)>|(https?:\/\/[^\s<>]+)|\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]/g;

function trimBareUrl(value: string): { url: string; trailing: string } {
  const match = /^(.*?)([.,;:!?，。；：！？、）】》]+)?$/.exec(value);
  if (!match) return { url: value, trailing: '' };
  let url = match[1];
  let trailing = match[2] ?? '';
  // Keep a closing parenthesis when it belongs to the URL itself.
  while (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
    url = url.slice(0, -1);
    trailing = `)${trailing}`;
  }
  return { url, trailing };
}

/**
 * A deliberately small Markdown inline reader. It recognises the syntax the
 * Lifelog actually uses instead of enabling arbitrary HTML or a plugin runtime.
 * Anything unknown remains visible as text.
 */
export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const previous = tokens[tokens.length - 1];
    if (previous?.type === 'text') previous.text += value;
    else tokens.push({ type: 'text', text: value });
  };

  let cursor = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0;
    pushText(text.slice(cursor, index));
    cursor = index + match[0].length;

    if (match[1] !== undefined && match[2] !== undefined) {
      const classified = classifyLinkDestination(match[2]);
      tokens.push({
        type: 'link',
        text: match[1],
        destination: classified.destination,
        kind: classified.kind
      });
    } else if (match[3] !== undefined) {
      const classified = classifyLinkDestination(match[3]);
      tokens.push({ type: 'link', text: match[3], destination: classified.destination, kind: classified.kind, bare: true });
    } else if (match[4] !== undefined) {
      const { url, trailing } = trimBareUrl(match[4]);
      const classified = classifyLinkDestination(url);
      tokens.push({ type: 'link', text: url, destination: classified.destination, kind: classified.kind, bare: true });
      pushText(trailing);
    } else if (match[5] !== undefined) {
      tokens.push({ type: 'strong', text: match[5] });
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'code', text: match[6] });
    } else if (match[7] !== undefined) {
      tokens.push({ type: 'tag', text: match[7] });
    }
  }
  pushText(text.slice(cursor));
  return tokens;
}

/** Turn a user-entered destination into a safe, explicit URL/path, or explain why not. */
export function normalizeLinkInput(raw: string): { value: string } | { error: string } {
  const input = raw.trim();
  if (!input) return { error: '请填写链接地址。' };
  if (/\s/.test(input) && !/^<.+>$/.test(input)) return { error: '链接地址中不能有空格；如有空格，请用尖括号包住。' };
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(input) || /^(?:\.{0,2}\/|#)/.test(input)
    ? input
    : /^[^\s]+\.[^\s]+$/.test(input)
      ? `https://${input}`
      : input;
  const { kind, destination } = classifyLinkDestination(candidate);
  if (kind === 'blocked') return { error: '只支持 http/https、mailto 或相对路径，其他协议不会写入。' };
  return { value: destination };
}

export function formatMarkdownLink(label: string, destination: string): string {
  const safeLabel = label.replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || destination;
  return `[${safeLabel}](${destination})`;
}
