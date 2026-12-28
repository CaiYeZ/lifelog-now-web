// Local display preferences only. Missing rows mean all periods visible and no open entry.
const KEY = 'lifelog.agenda.v1';
const LIMIT = 60;
const periods = new Set(['凌晨', '上午', '中午', '下午', '晚上']);

interface AgendaDay {
  day: string;
  open: string | null;
  folded: string[];
}

function readDays(): AgendaDay[] | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  try {
    const rows: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(-LIMIT).filter(row =>
      row && typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) &&
      (row.open === null || (typeof row.open === 'string' && row.open.length <= 256)) &&
      Array.isArray(row.folded) && row.folded.length <= periods.size &&
      row.folded.every((value: string) => periods.has(value))
    ).map(({ day, open, folded }) => ({ day, open, folded }));
  } catch {
    return [];
  }
}

export function readAgenda(day: string): AgendaDay {
  return readDays()?.find(row => row.day === day) ?? { day, open: null, folded: [] };
}

export function updateAgenda(day: string, change: (row: AgendaDay) => void) {
  const rows = readDays();
  if (!rows) return;
  const row = rows.find(item => item.day === day) ?? { day, open: null, folded: [] };
  change(row);
  const next = rows.filter(item => item.day !== day);
  if (row.open || row.folded.length) next.push(row);
  try {
    localStorage.setItem(KEY, JSON.stringify(next.slice(-LIMIT)));
  } catch {
    // Quota or privacy restrictions must not block the in-page interaction.
  }
}
