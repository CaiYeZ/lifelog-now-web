import { Footprints } from 'lucide-react';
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
      <header className="view-heading today-heading">
        <div>
          <span className="eyebrow">ONE DAY, ONE PAGE</span>
          <h1>一天，就是一页。</h1>
        </div>
        <p>这一天的小事，按时间一件件排在这里。点开记录，重读当时的旁白。</p>
        <button type="button" className="soft-button small" onClick={onOpenReview}>
          <Footprints size={14} /> 查看今年足迹
        </button>
      </header>
      <div className="today-paper paper-card">
        <DayPanel
          api={api}
          dayKey={dayKey}
          todayKey={todayKey}
          onDayChange={onDayChange}
          showToast={showToast}
          focusEntryId={focusEntryId}
          highlightQuery={highlightQuery}
          agendaMode
        />
      </div>
    </div>
  );
}
