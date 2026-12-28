/** Literal case-insensitive matches in original UTF-16 offsets, including overlaps. */
export function* textMatches(text: string, query: string) {
  const target = query.trim().toLowerCase();
  if (!target) return;
  const lower = text.toLowerCase();
  let at = lower.indexOf(target);
  if (at < 0) return;

  // Lowercasing İ produces two code units. Only build a map for expanding text.
  const offsets: number[] = [];
  if (lower.length !== text.length) {
    let index = 0;
    for (const char of text) {
      for (let i = 0; i < char.toLowerCase().length; i++) offsets.push(index);
      index += char.length;
    }
    offsets.push(text.length);
  }
  while (at >= 0) {
    const end = at + target.length;
    if (offsets.length) {
      let after = end;
      while (offsets[after] === offsets[end - 1]) after++;
      yield { start: offsets[at], end: offsets[after] };
    } else {
      yield { start: at, end };
    }
    at = lower.indexOf(target, at + 1);
  }
}
