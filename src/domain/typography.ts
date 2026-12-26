/**
 * Typora's Smart Dashes behaviour (the documented Windows/Linux rule):
 * `--` becomes an en dash, `---` becomes an em dash. Longer runs follow the
 * same left-to-right rule. This is display-time only; stored Markdown is kept.
 */
export function applyTyporaSmartDashes(text: string): string {
  return text.replace(/-{2,}/g, (run) => {
    let remaining = run.length;
    let result = '';
    while (remaining >= 3) {
      result += '—';
      remaining -= 3;
    }
    if (remaining === 2) result += '–';
    else if (remaining === 1) result += '-';
    return result;
  });
}
