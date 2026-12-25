import { CalendarDays, Footprints } from 'lucide-react';
import { DayPanel } from './DayPanel';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

export function TodayView({
  api,
  dayKey,
  todayKey,
  onDayChange,
  showToast,
  onOpenReview,
  focusEntryId,
  highlightQuery
}: {
  api: LifeLogApi;
  dayKey: string;
  todayKey: string;
  onDayChange: (dayKey: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
  onOpenReview: () => void;
  focusEntryId?: string;
  highlightQuery?: string;
}) {
  return (
    <div className="single-view today-view">
      <header className="view-heading">
        <div>
          <span className="eyebrow">ONE DAY, ONE PAGE</span>
          <h1>一天，就是一页。</h1>
        </div>
        <div className="heading-side">
          <p>不把一天拆成分钟账本。只读一读，那些时刻你真正写下了什么。</p>
          <button type="button" className="soft-button small" onClick={onOpenReview}>
            <Footprints size={14} /> 查看今年足迹
          </button>
        </div>
      </header>
      <div className="today-paper paper-card">
        <div className="today-paper-ribbon" aria-hidden="true">
          <CalendarDays size={18} /> 当日原稿
        </div>
        <DayPanel
          api={api}
          dayKey={dayKey}
          todayKey={todayKey}
          onDayChange={onDayChange}
          showToast={showToast}
          focusEntryId={focusEntryId}
          highlightQuery={highlightQuery}
        />
      </div>
    </div>
  );
}
