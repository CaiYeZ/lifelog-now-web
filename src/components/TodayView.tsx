import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Footprints } from 'lucide-react';
import { DayGlance } from './DayGlance';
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
  const [glanceSelectedId, setGlanceSelectedId] = useState<string | null>(null);
  const dayEntries = useMemo(
    () => api.entries.filter((entry) => entry.deletedAt === null && entry.dayKey === dayKey),
    [api.entries, dayKey]
  );
  const activeGlanceId = glanceSelectedId && dayEntries.some((entry) => entry.id === glanceSelectedId)
    ? glanceSelectedId
    : null;
  const effectiveFocusId = activeGlanceId ?? focusEntryId;

  useEffect(() => {
    setGlanceSelectedId(null);
  }, [dayKey]);

  useEffect(() => {
    if (focusEntryId) setGlanceSelectedId(null);
  }, [focusEntryId]);

  useEffect(() => {
    if (!activeGlanceId) return;
    const timer = window.setTimeout(() => {
      document.getElementById(`entry-${activeGlanceId}`)?.focus({ preventScroll: true });
    }, 170);
    return () => window.clearTimeout(timer);
  }, [activeGlanceId]);

  return (
    <div className="single-view today-view">
      <header className="view-heading today-heading">
        <div>
          <span className="eyebrow">ONE DAY, ONE PAGE</span>
          <h1>一天，就是一页。</h1>
        </div>
        <p>不把一天拆成分钟账本。只读一读，那些时刻你真正写下了什么。</p>
        <button type="button" className="soft-button small" onClick={onOpenReview}>
          <Footprints size={14} /> 查看今年足迹
        </button>
      </header>
      <DayGlance
        entries={dayEntries}
        dayKey={dayKey}
        todayKey={todayKey}
        selectedEntryId={activeGlanceId ?? focusEntryId ?? null}
        onSelect={setGlanceSelectedId}
      />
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
          focusEntryId={effectiveFocusId}
          highlightQuery={highlightQuery}
        />
      </div>
    </div>
  );
}
