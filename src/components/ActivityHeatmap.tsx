import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Footprints } from 'lucide-react';
import {
  activityIntensity,
  buildActivityCalendar,
  type ActivityDatum
} from '../domain/activity';
import { formatDayTitle } from '../domain/time';

const WEEKDAY_LABELS = ['一', '', '三', '', '五', '', '日'];

export const ActivityHeatmap = memo(function ActivityHeatmap({
  activity,
  earliestDay,
  todayKey,
  onOpenDay
}: {
  activity: Map<string, ActivityDatum>;
  earliestDay: string | null;
  todayKey: string;
  onOpenDay: (dayKey: string) => void;
}) {
  const currentYear = Number(todayKey.slice(0, 4));
  const years = useMemo(
    () =>
      [...new Set([
        ...activity.keys().map((dayKey) => Number(dayKey.slice(0, 4))),
        currentYear
      ])].sort((a, b) => b - a),
    [activity, currentYear]
  );
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const year = years.includes(selectedYear) ? selectedYear : currentYear;
  const calendar = useMemo(() => buildActivityCalendar(year), [year]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const todayRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    // End the initial window at today, not at December's disabled weeks.
    // Keep that alignment on rotation unless the reader has scrolled away.
    let aligned: number | undefined;
    const align = () => {
      const max = node.scrollWidth - node.clientWidth;
      if (aligned !== undefined && Math.abs(node.scrollLeft - Math.min(aligned, max)) > 1) return;
      const cell = todayRef.current;
      node.scrollLeft = cell
        ? node.scrollLeft + cell.getBoundingClientRect().right - node.getBoundingClientRect().right + 8
        : max;
      aligned = node.scrollLeft;
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(node);
    return () => observer.disconnect();
  }, [year, todayKey]);
  const yearPrefix = `${year}-`;
  const yearDays = [...activity.entries()].filter(([dayKey]) => dayKey.startsWith(yearPrefix));
  const recordedDays = yearDays.filter(([, datum]) => datum.count > 0).length;
  const timeBlocks = yearDays.reduce((sum, [, datum]) => sum + datum.count, 0);
  const startsLater = Boolean(earliestDay && earliestDay > `${year}-01-01`);
  const startsAfterYear = Boolean(earliestDay && earliestDay > `${year}-12-31`);

  return (
    <section className="activity-card paper-card" aria-labelledby="activity-heading">
      <div className="activity-head">
        <div className="activity-title">
          <span className="activity-icon"><Footprints size={18} /></span>
          <div>
            <h2 id="activity-heading">日子留下的密度</h2>
          </div>
        </div>
        <div className="activity-summary">
          <strong>{recordedDays} 天</strong>
          <span>{timeBlocks} 个时间块</span>
          {years.length > 1 && (
            <label className="activity-year">
              <span className="sr-only">年份</span>
              <select value={year} onChange={(event) => setSelectedYear(Number(event.target.value))}>
                {years.map((value) => <option key={value} value={value}>{value} 年</option>)}
              </select>
            </label>
          )}
        </div>
      </div>
      <p className="activity-caption">
        每一格是一天，颜色只看当天留下了多少个时间块。这里不计算时长，也不把记录较密的一天算成更高效。
      </p>
      <div className="heatmap-scroll" ref={scrollRef} tabIndex={0} aria-label="年度足迹，可横向滚动">
        <div className="heatmap-canvas">
          <div
            className="heatmap-months"
            style={{
              marginLeft: 27,
              gridTemplateColumns: `repeat(${calendar.weekCount}, var(--heat-size))`
            }}
          >
            {calendar.monthLabels.map((label) => (
              <span key={label.month} style={{ gridColumnStart: label.week + 1 }}>{label.month}月</span>
            ))}
          </div>
          <div className="heatmap-body">
            <div className="heatmap-weekdays" aria-hidden="true">
              {WEEKDAY_LABELS.map((label, index) => <span key={index}>{label}</span>)}
            </div>
            <div
              className="heatmap-grid"
              style={{
                gridTemplateColumns: `repeat(${calendar.weekCount}, var(--heat-size))`,
                gridTemplateRows: 'repeat(7, var(--heat-size))'
              }}
            >
              {calendar.cells.map((cell) => {
                const datum = activity.get(cell.dayKey);
                const beforeStart = !earliestDay || cell.dayKey < earliestDay;
                const future = cell.dayKey > todayKey;
                const disabled = beforeStart || future;
                const level = datum ? activityIntensity(datum.count) : 0;
                const stateLabel = datum
                  ? `留下 ${datum.count} 个时间块`
                  : future
                    ? '还没到这一天'
                    : beforeStart
                      ? '开始记录之前'
                      : '没有留下记录';
                return (
                  <button
                    key={cell.dayKey}
                    ref={cell.dayKey === todayKey ? todayRef : undefined}
                    type="button"
                    className={`heatmap-cell level-${level}${disabled ? ' is-outside' : ''}`}
                    style={{ gridColumn: cell.week + 1, gridRow: cell.weekday + 1 }}
                    disabled={disabled}
                    onClick={() => onOpenDay(cell.dayKey)}
                    title={`${formatDayTitle(cell.dayKey)} · ${stateLabel}`}
                    aria-label={`${formatDayTitle(cell.dayKey)}，${stateLabel}${disabled ? '' : '，打开当天'}`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="activity-foot">
        <div className="heatmap-legend" aria-label="颜色图例：时间块数量由少到多">
          <span>少</span>
          {[0, 1, 2, 3, 4].map((level) => <i key={level} className={`heatmap-swatch level-${level}`} />)}
          <span>多</span>
        </div>
        <span>
          {startsAfterYear
            ? '这一年还没有开始记录。'
            : startsLater
              ? `记录从 ${earliestDay} 开始，之前的浅格不是漏记。`
              : '点击有颜色的格子，回到那一天。'}
        </span>
      </div>
    </section>
  );
});
