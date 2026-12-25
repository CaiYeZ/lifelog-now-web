export interface ArchiveMonth {
  key: string;
  year: number;
  month: number;
  days: string[];
}

export interface ArchiveYear {
  year: number;
  months: ArchiveMonth[];
}

/** Group day keys into year and month cards, newest first at every level. */
export function buildArchiveYears(dayKeys: string[]): ArchiveYear[] {
  const daysByMonth = new Map<string, string[]>();
  for (const day of new Set(dayKeys)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const key = day.slice(0, 7);
    const list = daysByMonth.get(key) ?? [];
    list.push(day);
    daysByMonth.set(key, list);
  }
  const years = [...new Set([...daysByMonth.keys()].map((key) => Number(key.slice(0, 4))))]
    .sort((a, b) => b - a);
  return years.map((year) => ({
    year,
    months: Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const key = `${year}-${String(month).padStart(2, '0')}`;
      return {
        key,
        year,
        month,
        days: [...(daysByMonth.get(key) ?? [])].sort().reverse()
      };
    })
  }));
}
