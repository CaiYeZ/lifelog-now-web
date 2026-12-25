import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  MapPin,
  Search,
  Shuffle,
  X
} from 'lucide-react';
import { buildActivityMap, firstRecordedDay } from '../domain/activity';
import { buildArchiveYears, type ArchiveMonth } from '../domain/archive';
import {
  countLegacyTimeBlocks,
  legacyDayExcerpt,
  legacySearchSnippet
} from '../domain/legacy';
import { legacyLocations, locationUsage } from '../domain/locations';
import {
  formatClock,
  formatDayTitle,
  formatShortDate
} from '../domain/time';
import {
  BACKGROUND_KIND_LABEL,
  backgroundKindOf,
  LOG_MODES,
  MODE_LABEL,
  type Entry,
  type LegacyDocument,
  type LogMode
} from '../domain/types';
import type { LifeLogApi } from '../state/useLifeLog';
import { ActivityHeatmap } from './ActivityHeatmap';
import { RichText } from './RichText';

type ModeFilter = 'all' | LogMode | 'legacy';
const SEARCH_PAGE_SIZE = 40;

function snippetFor(entry: Entry): string {
  if (entry.note) {
    const firstLine = entry.note.split('\n').find((line) => line.trim());
    if (firstLine) return firstLine.length > 58 ? `${firstLine.slice(0, 58)}…` : firstLine;
  }
  return entry.items.slice(0, 2).join(' · ') ||
    (entry.background
      ? `${BACKGROUND_KIND_LABEL[backgroundKindOf(entry.backgroundKind)]}：${entry.background}`
      : '');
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

function dayCard(
  day: string,
  list: Entry[],
  document: LegacyDocument | undefined,
  onOpenDay: (dayKey: string) => void
) {
  const last = list[list.length - 1];
  const dateNumber = Number(day.slice(-2));
  const weekday = formatDayTitle(day).split('· ')[1];
  const summary = last
    ? snippetFor(last)
    : document
      ? legacyDayExcerpt(document)
      : '';
  const meta = [
    list.length ? `${list.length} 笔记录` : '',
    document ? `${countLegacyTimeBlocks(document.content)} 个时间块 · 历史原稿` : ''
  ].filter(Boolean).join(' · ');
  return (
    <button key={day} type="button" className="day-card" onClick={() => onOpenDay(day)}>
      <span className={`day-card-date day-card-date-${last?.mode ?? 'legacy'}`}>
        <strong>{String(dateNumber).padStart(2, '0')}</strong>
        <small>{weekday}</small>
      </span>
      <span className="day-card-copy">
        <span className="day-card-meta">{meta}</span>
        <span className="day-card-snippet"><RichText text={summary} links={false} /></span>
      </span>
      <ArrowUpRight size={18} className="day-card-arrow" />
    </button>
  );
}

function MonthDaysPanel({
  month,
  dayMap,
  legacyByDay,
  onOpenDay
}: {
  month: ArchiveMonth;
  dayMap: Map<string, Entry[]>;
  legacyByDay: Map<string, LegacyDocument>;
  onOpenDay: (dayKey: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const grid = panel?.parentElement?.querySelector<HTMLElement>('.month-grid');
    if (panel && grid) {
      // The panel reserves its full layout height immediately (only its visual
      // reveal is animated), so the month grid can be aligned now instead of
      // jumping later when the animation finishes. Measure after commit and
      // before paint, while overriding the document's smooth-scroll CSS.
      const margin = parseFloat(getComputedStyle(grid).scrollMarginTop) || 0;
      const target = window.scrollY + grid.getBoundingClientRect().top - margin;
      const root = document.documentElement;
      const previousBehavior = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';
      window.scrollTo(0, Math.max(0, target));
      root.style.scrollBehavior = previousBehavior;
    }
    const frame = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (!shown) return;
    // The page is already aligned and the reveal is the only motion left;
    // settle keyboard focus on the first card without scrolling again.
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 400;
    const timer = window.setTimeout(() => {
      const firstCard = panelRef.current?.querySelector<HTMLButtonElement>('.day-card');
      if (!firstCard) return;
      firstCard.focus({ preventScroll: true });
    }, 360);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <div
      ref={panelRef}
      id={`month-days-${month.key}`}
      className={`month-days-panel ${shown ? 'is-open' : ''}`}
    >
      <div className="month-days-inner">
        <div className="month-days-heading">
          <strong>{month.year}年{month.month}月</strong>
          <span>{month.days.length} 天的日卡</span>
        </div>
        <div className="day-card-grid">
          {month.days.map((day) =>
            dayCard(day, dayMap.get(day) ?? [], legacyByDay.get(day), onOpenDay)
          )}
        </div>
      </div>
    </div>
  );
}

export function ReviewView({
  api,
  todayKey,
  query,
  onQueryChange,
  onOpenDay
}: {
  api: LifeLogApi;
  todayKey: string;
  query: string;
  onQueryChange: (query: string) => void;
  onOpenDay: (
    dayKey: string,
    target?: { entryId?: string; query?: string }
  ) => void;
}) {
  const active = useMemo(() => api.entries.filter((entry) => entry.deletedAt === null), [api.entries]);
  const allDays = useMemo(
    () => [...new Set([...active.map((entry) => entry.dayKey), ...api.legacyDocuments.map((document) => document.dayKey)])].sort().reverse(),
    [active, api.legacyDocuments]
  );
  const activity = useMemo(
    () => buildActivityMap(api.entries, api.legacyDocuments),
    [api.entries, api.legacyDocuments]
  );
  const earliestDay = useMemo(
    () => firstRecordedDay(api.entries, api.legacyDocuments),
    [api.entries, api.legacyDocuments]
  );

  const [locationFilter, setLocationFilter] = useState('all');
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const [closedYears, setClosedYears] = useState<Set<string>>(() => new Set());
  const [searchLimit, setSearchLimit] = useState(SEARCH_PAGE_SIZE);

  const yearOptions = useMemo(
    () => [...new Set(allDays.map((day) => day.slice(0, 4)))].sort().reverse(),
    [allDays]
  );
  const locationOptions = useMemo(() => {
    const names = [
      ...locationUsage(active).map((item) => item.name),
      ...api.legacyDocuments.flatMap((document) => legacyLocations(document.content))
    ];
    return [...new Set(names)];
  }, [active, api.legacyDocuments]);

  const visibleEntries = useMemo(
    () => active.filter((entry) => {
      if (yearFilter !== 'all' && !entry.dayKey.startsWith(`${yearFilter}-`)) return false;
      if (modeFilter === 'legacy') return false;
      if (modeFilter !== 'all' && entry.mode !== modeFilter) return false;
      if (locationFilter !== 'all' && entry.location !== locationFilter) return false;
      return true;
    }),
    [active, locationFilter, modeFilter, yearFilter]
  );
  const visibleLegacy = useMemo(
    () => api.legacyDocuments.filter((document) => {
      if (yearFilter !== 'all' && !document.dayKey.startsWith(`${yearFilter}-`)) return false;
      if (modeFilter !== 'all' && modeFilter !== 'legacy') return false;
      if (locationFilter !== 'all' && !legacyLocations(document.content).includes(locationFilter)) return false;
      return true;
    }),
    [api.legacyDocuments, locationFilter, modeFilter, yearFilter]
  );
  const filtersActive = yearFilter !== 'all' || modeFilter !== 'all' || locationFilter !== 'all';
  const clearFilters = () => {
    setYearFilter('all');
    setModeFilter('all');
    setLocationFilter('all');
  };

  const dayMap = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const entry of visibleEntries) {
      const list = map.get(entry.dayKey) ?? [];
      list.push(entry);
      map.set(entry.dayKey, list);
    }
    return map;
  }, [visibleEntries]);
  const legacyByDay = useMemo(
    () => new Map(visibleLegacy.map((document) => [document.dayKey, document])),
    [visibleLegacy]
  );
  const days = useMemo(
    () => [...new Set([...dayMap.keys(), ...legacyByDay.keys()])].sort().reverse(),
    [dayMap, legacyByDay]
  );
  const needle = query.trim().toLowerCase();
  const searchResults = useMemo(() => {
    if (!needle) return [];
    const matches: (
      | { kind: 'legacy'; id: string; dayKey: string; document: LegacyDocument }
      | { kind: 'entry'; id: string; dayKey: string; entry: Entry }
    )[] = [];
    for (const document of visibleLegacy) {
      if (!document.content.toLowerCase().includes(needle)) continue;
      matches.push({ kind: 'legacy', id: document.id, dayKey: document.dayKey, document });
    }
    for (const entry of [...visibleEntries].reverse()) {
      if (!entryMatches(entry, needle)) continue;
      matches.push({ kind: 'entry', id: entry.id, dayKey: entry.dayKey, entry });
    }
    return matches.sort((a, b) => b.dayKey.localeCompare(a.dayKey));
  }, [needle, visibleEntries, visibleLegacy]);
  const matchCount = searchResults.length;
  const archiveYears = useMemo(() => buildArchiveYears(days), [days]);
  const openMonthData = useMemo(
    () => openMonth
      ? archiveYears.flatMap((year) => year.months).find((month) => month.key === openMonth) ?? null
      : null,
    [archiveYears, openMonth]
  );

  useEffect(() => {
    setSearchLimit(SEARCH_PAGE_SIZE);
  }, [locationFilter, modeFilter, needle, yearFilter]);

  const chooseMonth = (key: string) => {
    if (openMonth === key) {
      setOpenMonth(null);
      return;
    }
    setOpenMonth(key);
  };

  const toggleYear = (year: number) => {
    setClosedYears((previous) => {
      const next = new Set(previous);
      const key = String(year);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const randomDay = () => {
    if (!days.length) return;
    onOpenDay(days[Math.floor(Math.random() * days.length)]);
  };

  const renderMonthTile = (month: ArchiveMonth) => {
    const hasData = month.days.length > 0;
    const selected = openMonth === month.key;
    const blockCount = month.days.reduce(
      (sum, day) => sum + (activity.get(day)?.count ?? 0),
      0
    );
    return (
      <button
        key={month.key}
        type="button"
        className={`month-card ${hasData ? '' : 'is-empty'} ${selected ? 'is-selected' : ''}`}
        disabled={!hasData}
        aria-expanded={hasData ? selected : undefined}
        aria-controls={`month-days-${month.key}`}
        aria-label={`${month.year}年${month.month}月，${
          hasData ? `${month.days.length} 天，${blockCount} 个时间块，点击${selected ? '收起' : '展开'}日卡` : '还没有记录'
        }`}
        onClick={() => chooseMonth(month.key)}
      >
        <span className="month-card-date">
          <strong>{month.month}</strong>
          <small>月</small>
        </span>
        <span className="month-card-meta">
          {hasData ? (
            <>
              <span>{month.days.length} 天</span>
              <span className="month-card-blocks">{blockCount} 个时间块</span>
            </>
          ) : '还没有记录'}
        </span>
        {hasData && <ChevronDown size={16} className="month-card-chevron" aria-hidden="true" />}
      </button>
    );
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
          <h2>{allDays.length ? `已经写下了 ${allDays.length} 天的生活。` : '第一页，还在等你。'}</h2>
          <p>
            {allDays.length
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
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="搜一个词，回到那一天…"
            />
            {query && (
              <button type="button" onClick={() => onQueryChange('')} aria-label="清除搜索">
                <X size={16} />
              </button>
            )}
          </label>
          {allDays.length > 0 && (
            <button type="button" className="soft-button shuffle-button" onClick={randomDay}>
              <Shuffle size={16} /> 随手翻一页
            </button>
          )}
          {yearOptions.length > 1 && (
            <label className="review-filter">
              <span className="sr-only">按年份筛选</span>
              <select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}>
                <option value="all">全部年份</option>
                {yearOptions.map((year) => <option key={year} value={year}>{year} 年</option>)}
              </select>
            </label>
          )}
          {locationOptions.length > 0 && (
            <label className="review-filter location-filter">
              <MapPin size={14} aria-hidden="true" />
              <span className="sr-only">按地点筛选</span>
              <select value={locationFilter} onChange={(event) => setLocationFilter(event.target.value)}>
                <option value="all">全部地点</option>
                {locationOptions.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
          )}
          {allDays.length > 0 && (
            <label className="review-filter">
              <span className="sr-only">按记录类型筛选</span>
              <select value={modeFilter} onChange={(event) => setModeFilter(event.target.value as ModeFilter)}>
                <option value="all">全部类型</option>
                {LOG_MODES.map((mode) => <option key={mode} value={mode}>{MODE_LABEL[mode]}</option>)}
                {api.legacyDocuments.length > 0 && <option value="legacy">历史原稿</option>}
              </select>
            </label>
          )}
          {filtersActive && (
            <button type="button" className="text-button review-clear-filters" onClick={clearFilters}>
              清除筛选
            </button>
          )}
        </div>
      </section>

      {allDays.length > 0 && (
        <ActivityHeatmap
          activity={activity}
          earliestDay={earliestDay}
          todayKey={todayKey}
          onOpenDay={onOpenDay}
        />
      )}

      {needle ? (
        <section className="search-results" aria-live="polite">
          <div className="section-heading">
            <h2>搜到 {matchCount} 处记录与原稿</h2>
            <span>关键词「{query.trim()}」</span>
          </div>
          {matchCount === 0 ? (
            <div className="plain-empty">
              <Search size={26} strokeWidth={1.4} />
              <p>想不起原话也没关系，换一个更短、更具体的词试试。</p>
            </div>
          ) : (
            <>
              <div className="search-result-list">
                {searchResults.slice(0, searchLimit).map((result) => {
                  if (result.kind === 'legacy') {
                    return (
                      <button
                        key={`legacy-${result.id}`}
                        type="button"
                        className="search-result-card is-legacy"
                        onClick={() => onOpenDay(result.dayKey, { query: query.trim() })}
                      >
                        <span className="search-result-date mode-text-legacy">
                          {formatShortDate(result.dayKey)} · 历史原稿
                        </span>
                        <span className="search-result-text">
                          <RichText text={legacySearchSnippet(result.document.content, query)} query={query} links={false} />
                        </span>
                        <ArrowUpRight size={17} />
                      </button>
                    );
                  }
                  const entry = result.entry;
                  const text = [
                    ...entry.items,
                    entry.note,
                    entry.background
                      ? `${BACKGROUND_KIND_LABEL[backgroundKindOf(entry.backgroundKind)]}：${entry.background}`
                      : '',
                    entry.location ? `@${entry.location}` : ''
                  ].filter(Boolean).join('  ·  ');
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className="search-result-card"
                      onClick={() => onOpenDay(entry.dayKey, { entryId: entry.id, query: query.trim() })}
                    >
                      <span className={`search-result-date mode-text-${entry.mode}`}>
                        {formatShortDate(entry.dayKey)} · {formatClock(entry.observedAt, entry.offsetMinutes)} {MODE_LABEL[entry.mode]}
                      </span>
                      <span className="search-result-text"><RichText text={text} query={query} links={false} /></span>
                      <ArrowUpRight size={17} />
                    </button>
                  );
                })}
              </div>
              {matchCount > searchLimit && (
                <button
                  type="button"
                  className="soft-button search-more"
                  onClick={() => setSearchLimit((count) => count + SEARCH_PAGE_SIZE)}
                >
                  显示更多（还有 {matchCount - searchLimit} 处）
                </button>
              )}
            </>
          )}
        </section>
      ) : allDays.length === 0 ? (
        <div className="plain-empty review-empty">
          <BookOpen size={34} strokeWidth={1.3} />
          <p>这里的每一页，都从一次诚实的落笔开始。</p>
        </div>
      ) : days.length === 0 ? (
        <div className="plain-empty review-empty">
          <Search size={28} strokeWidth={1.4} />
          <p>这个筛选条件下还没有记录。</p>
          <button type="button" className="soft-button" onClick={clearFilters}>清除筛选</button>
        </div>
      ) : (
        <div className="archive">
          {archiveYears.length > 1 ? (
            archiveYears.map((yearGroup) => {
              const collapsed = closedYears.has(String(yearGroup.year));
              const yearDays = yearGroup.months.flatMap((month) => month.days);
              const yearMonths = yearGroup.months.filter((month) => month.days.length > 0);
              const yearBlocks = yearDays.reduce(
                (sum, day) => sum + (activity.get(day)?.count ?? 0),
                0
              );
              return (
                <section className="year-group" key={yearGroup.year}>
                  <button
                    type="button"
                    className="year-card"
                    aria-expanded={!collapsed}
                    aria-controls={`year-months-${yearGroup.year}`}
                    aria-label={`${yearGroup.year}年，${yearMonths.length} 个月份，${yearDays.length} 天，${yearBlocks} 个时间块，点击${collapsed ? '展开' : '收起'}月份`}
                    onClick={() => toggleYear(yearGroup.year)}
                  >
                    <span className="year-card-date">
                      <strong>{yearGroup.year}</strong>
                      <small>YEAR</small>
                    </span>
                    <span className="year-card-copy">
                      <strong>{yearMonths.length} 个月份</strong>
                      <small>{yearDays.length} 天 · {yearBlocks} 个时间块</small>
                    </span>
                    <span className="archive-card-action">{collapsed ? '展开年份' : '收起年份'}</span>
                    <ChevronDown size={19} className="archive-chevron" aria-hidden="true" />
                  </button>
                  {!collapsed && (
                    <div className="year-months" id={`year-months-${yearGroup.year}`}>
                      <div className="month-grid">
                        {yearGroup.months.map(renderMonthTile)}
                      </div>
                      {openMonthData && openMonthData.year === yearGroup.year && (
                        <MonthDaysPanel
                          key={openMonthData.key}
                          month={openMonthData}
                          dayMap={dayMap}
                          legacyByDay={legacyByDay}
                          onOpenDay={onOpenDay}
                        />
                      )}
                    </div>
                  )}
                </section>
              );
            })
          ) : (
            <>
              <div className="month-grid">
                {archiveYears[0]?.months.map(renderMonthTile)}
              </div>
              {openMonthData && (
                <MonthDaysPanel
                  key={openMonthData.key}
                  month={openMonthData}
                  dayMap={dayMap}
                  legacyByDay={legacyByDay}
                  onOpenDay={onOpenDay}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
