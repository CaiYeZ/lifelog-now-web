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

const BRACKET_PATTERN =
  /\[([^\]\n]+)\](?:\((<[^>\n]+>|[^\s)\n]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\))?/y;
const INLINE_PATTERN =
  /\[|<((?:https?:\/\/|mailto:)[^>\s]+)>|(https?:\/\/[^\s<>]+)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;

function trimBareUrl(value: string): { url: string; trailing: string } {
  let end = value.length;
  while (end && /[.,;:!?，。；：！？、）】》]/.test(value[end - 1])) end--;
  if (value[end - 1] === ')') {
    // Count once, then remove only excess closing parentheses at the end.
    let excess = 0;
    for (let i = 0; i < end; i++) {
      if (value[i] === ')') excess++;
      else if (value[i] === '(') excess--;
    }
    while (excess > 0 && value[end - 1] === ')') {
      end--;
      excess--;
    }
  }
  return { url: value.slice(0, end), trailing: value.slice(end) };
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
  let skipBracketsUntil = 0;
  const pattern = new RegExp(INLINE_PATTERN);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const index = match.index;
    if (match[0] === '[') {
      if (index < skipBracketsUntil || text[index + 1] === ']') continue;
      BRACKET_PATTERN.lastIndex = index;
      const bracket = BRACKET_PATTERN.exec(text);
      if (!bracket) {
        // No closing bracket on this line. Other inline syntax still applies.
        const newline = text.indexOf('\n', index);
        skipBracketsUntil = newline < 0 ? text.length : newline;
        continue;
      }
      pushText(text.slice(cursor, index));
      cursor = pattern.lastIndex = BRACKET_PATTERN.lastIndex;
      tokens.push(bracket[2] === undefined
        ? { type: 'tag', text: bracket[1] }
        : { type: 'link', text: bracket[1], ...classifyLinkDestination(bracket[2]) });
      continue;
    }
    pushText(text.slice(cursor, index));
    cursor = pattern.lastIndex;
    if (match[1] !== undefined) {
      const classified = classifyLinkDestination(match[1]);
      tokens.push({ type: 'link', text: match[1], destination: classified.destination, kind: classified.kind, bare: true });
    } else if (match[2] !== undefined) {
      const { url, trailing } = trimBareUrl(match[2]);
      const classified = classifyLinkDestination(url);
      tokens.push({ type: 'link', text: url, destination: classified.destination, kind: classified.kind, bare: true });
      pushText(trailing);
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'strong', text: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ type: 'code', text: match[4] });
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
