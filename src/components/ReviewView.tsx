import { useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, BookOpen, Search, Shuffle, X } from 'lucide-react';
import { formatClock, formatDayTitle, formatMonthTitle, formatShortDate } from '../domain/time';
import { MODE_LABEL, type Entry } from '../domain/types';
import type { LifeLogApi } from '../state/useLifeLog';

function snippetFor(entry: Entry): string {
  if (entry.note) {
    const firstLine = entry.note.split('\n').find((line) => line.trim());
    if (firstLine) return firstLine.length > 58 ? `${firstLine.slice(0, 58)}…` : firstLine;
  }
  return entry.items.slice(0, 2).join(' · ') || (entry.background ? `背景播放：${entry.background}` : '');
}

function Highlight({ text, query }: { text: string; query: string }) {
  const clean = query.trim();
  if (!clean) return <>{text}</>;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === clean.toLowerCase() ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>
      )}
    </>
  );
}

function entryMatches(entry: Entry, needle: string): boolean {
  const haystack = [
    ...entry.items,
    entry.note,
    entry.background ?? '',
    entry.location ?? ''
  ]
    .join('\n')
    .toLowerCase();
  return haystack.includes(needle);
}

export function ReviewView({
  api,
  onOpenDay
}: {
  api: LifeLogApi;
  todayKey: string;
  onOpenDay: (dayKey: string) => void;
}) {
  const [query, setQuery] = useState('');
  const active = useMemo(() => api.entries.filter((entry) => entry.deletedAt === null), [api.entries]);
  const dayMap = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const entry of active) {
      const list = map.get(entry.dayKey) ?? [];
      list.push(entry);
      map.set(entry.dayKey, list);
    }
    return map;
  }, [active]);
  const days = useMemo(() => [...dayMap.keys()].sort().reverse(), [dayMap]);
  const needle = query.trim().toLowerCase();
  const searchMatches = useMemo(
    () => (needle ? active.filter((entry) => entryMatches(entry, needle)) : []),
    [active, needle]
  );

  const months = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const day of days) {
      const key = day.slice(0, 7);
      const list = groups.get(key) ?? [];
      list.push(day);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [days]);

  const randomDay = () => {
    if (!days.length) return;
    const day = days[Math.floor(Math.random() * days.length)];
    onOpenDay(day);
  };

  return (
    <div className="single-view review-view">
      <header className="view-heading review-heading">
        <div>
          <span className="eyebrow">READ IT AGAIN</span>
          <h1>重读，是另一半。</h1>
        </div>
        <p>写下来是为了留下。再翻开，才会发现那些日子怎样慢慢成了现在的你。</p>
      </header>

      <section className="review-hero paper-card">
        <div className="review-hero-mark" aria-hidden="true"><BookOpen size={24} /></div>
        <div>
          <span className="eyebrow">你的本子</span>
          <h2>{days.length ? `已经写下了 ${days.length} 天的生活。` : '第一页，还在等你。'}</h2>
          <p>
            {days.length
              ? '这里没有效率分数，也不替你计算花了多少时间。只有当时写下的事实，和当时的你。'
              : '当你在「落笔」里记下第一条，这里会留下那一天的入口。'}
          </p>
        </div>
        <div className="review-hero-actions">
          <label className="search-box">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">在日志中搜索</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜一个词，回到那一天…"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="清除搜索">
                <X size={16} />
              </button>
            )}
          </label>
          {days.length > 0 && (
            <button type="button" className="soft-button shuffle-button" onClick={randomDay}>
              <Shuffle size={16} /> 随手翻一页
            </button>
          )}
        </div>
      </section>

      {needle ? (
        <section className="search-results" aria-live="polite">
          <div className="section-heading">
            <h2>搜到 {searchMatches.length} 条记录</h2>
            <span>关键词「{query.trim()}」</span>
          </div>
          {searchMatches.length === 0 ? (
            <div className="plain-empty">
              <Search size={26} strokeWidth={1.4} />
              <p>想不起原话也没关系，换一个更短、更具体的词试试。</p>
            </div>
          ) : (
            <div className="search-result-list">
              {[...searchMatches].reverse().map((entry) => {
                const text = [...entry.items, entry.note, entry.background ? `背景播放：${entry.background}` : '', entry.location ? `@${entry.location}` : '']
                  .filter(Boolean)
                  .join('  ·  ');
                return (
                  <button key={entry.id} type="button" className="search-result-card" onClick={() => onOpenDay(entry.dayKey)}>
                    <span className={`search-result-date mode-text-${entry.mode}`}>
                      {formatShortDate(entry.dayKey)} · {formatClock(entry.observedAt, entry.offsetMinutes)} {MODE_LABEL[entry.mode]}
                    </span>
                    <span className="search-result-text"><Highlight text={text} query={query} /></span>
                    <ArrowUpRight size={17} />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      ) : days.length === 0 ? (
        <div className="plain-empty review-empty">
          <BookOpen size={34} strokeWidth={1.3} />
          <p>这里的每一页，都从一次诚实的落笔开始。</p>
        </div>
      ) : (
        <div className="archive">
          {months.map(([month, monthDays]) => (
            <section className="month-group" key={month}>
              <div className="section-heading">
                <h2>{formatMonthTitle(`${month}-01`)}</h2>
                <span>{monthDays.reduce((sum, day) => sum + (dayMap.get(day)?.length ?? 0), 0)} 笔</span>
              </div>
              <div className="day-card-grid">
                {monthDays.map((day) => {
                  const list = dayMap.get(day) ?? [];
                  const last = list[list.length - 1];
                  const dateNumber = Number(day.slice(-2));
                  const weekday = formatDayTitle(day).split('· ')[1];
                  return (
                    <button key={day} type="button" className="day-card" onClick={() => onOpenDay(day)}>
                      <span className={`day-card-date day-card-date-${last.mode}`}>
                        <strong>{String(dateNumber).padStart(2, '0')}</strong>
                        <small>{weekday}</small>
                      </span>
                      <span className="day-card-copy">
                        <span className="day-card-meta">{list.length} 笔记录</span>
                        <span className="day-card-snippet">{snippetFor(last)}</span>
                      </span>
                      <ArrowUpRight size={18} className="day-card-arrow" />
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
