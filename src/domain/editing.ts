export const AUTO_PAIR_OPEN: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '（': '）',
  '【': '】',
  '《': '》',
  '「': '」',
  '『': '』',
  '“': '”',
  '‘': '’',
  '"': '"',
  "'": "'",
  '`': '`'
};

const AUTO_PAIR_CLOSE = new Set(Object.values(AUTO_PAIR_OPEN));

export interface TextEditResult {
  value: string;
  start: number;
  end: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function quoteFollowsWord(value: string, position: number, key: string): boolean {
  return (key === '"' || key === "'") && /[A-Za-z0-9_]/.test(value[position - 1] ?? '');
}

/**
 * Handle one physical keystroke before the browser inserts it:
 * insert both sides of brackets/quotes, skip over a close already in front of
 * the caret, or remove an empty auto-inserted pair with Backspace.
 */
export function autoPairOnKeyDown(
  value: string,
  rawStart: number,
  rawEnd: number,
  key: string
): TextEditResult | null {
  const start = clamp(rawStart, 0, value.length);
  const end = clamp(rawEnd, start, value.length);
  const before = value.slice(0, start);
  const selected = value.slice(start, end);
  const after = value.slice(end);

  if (end === start && AUTO_PAIR_CLOSE.has(key) && after.startsWith(key)) {
    return { value, start: start + 1, end: start + 1 };
  }

  if (key === 'Backspace' && start === end && start > 0) {
    const open = value[start - 1];
    const close = AUTO_PAIR_OPEN[open];
    if (close && after.startsWith(close)) {
      return {
        value: value.slice(0, start - 1) + value.slice(start + 1),
        start: start - 1,
        end: start - 1
      };
    }
  }

  const close = AUTO_PAIR_OPEN[key];
  if (!close || quoteFollowsWord(before, start, key)) return null;
  if (start !== end) {
    return {
      value: `${before}${key}${selected}${close}${after}`,
      start: start + 1,
      end: end + 1
    };
  }
  return {
    value: `${before}${key}${close}${after}`,
    start: start + 1,
    end: start + 1
  };
}

/**
 * Fallback for characters that arrive without a useful keydown (IME commits,
 * insertText, tests): add the closing half only when exactly one opener was
 * inserted at the reported caret without replacing any existing text.
 */
export function autoPairAfterChange(
  previous: string,
  next: string,
  selectionStart: number
): TextEditResult | null {
  const caret = clamp(selectionStart, 0, next.length);
  if (caret < 1 || next.length !== previous.length + 1) return null;
  const opening = next[caret - 1];
  const close = AUTO_PAIR_OPEN[opening];
  if (!close) return null;
  if (`${next.slice(0, caret - 1)}${next.slice(caret)}` !== previous) return null;
  if (quoteFollowsWord(next.slice(0, caret - 1), caret - 1, opening)) return null;
  return {
    value: `${next.slice(0, caret)}${close}${next.slice(caret)}`,
    start: caret,
    end: caret
  };
}

export interface LineInsertion {
  value: string;
  caret: number;
}

/**
 * Insert a quick item or purchase as an items-list line near the caret without
 * splitting the current item: blank line -> replace it; line start -> insert
 * before it; elsewhere -> insert after the current line. With a text selection
 * the selected range is replaced by the new line.
 */
export function insertLineAtSelection(
  value: string,
  rawStart: number,
  rawEnd: number,
  line: string
): LineInsertion {
  const item = line.trim();
  const start = clamp(rawStart, 0, value.length);
  const end = clamp(rawEnd, start, value.length);
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = value.indexOf('\n', start);
  const lineEnd = nextBreak < 0 ? value.length : nextBreak;

  if (end > start) {
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const suffix = after && !after.startsWith('\n') ? '\n' : '';
    return {
      value: `${before}${prefix}${item}${suffix}${after}`,
      caret: before.length + prefix.length + item.length
    };
  }

  if (value.slice(lineStart, lineEnd).trim() === '') {
    return {
      value: `${value.slice(0, lineStart)}${item}${value.slice(lineEnd)}`,
      caret: lineStart + item.length
    };
  }
  if (start === lineStart) {
    return {
      value: `${value.slice(0, lineStart)}${item}\n${value.slice(lineStart)}`,
      caret: lineStart + item.length
    };
  }
  return {
    value: `${value.slice(0, lineEnd)}\n${item}${value.slice(lineEnd)}`,
    caret: lineEnd + 1 + item.length
  };
}
