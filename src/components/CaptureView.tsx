import { useEffect, useState } from 'react';
import { Composer } from './Composer';
import { DayPanel } from './DayPanel';
import { currentDayKey } from '../domain/time';
import { PREFERENCES_CHANGED_EVENT, PREFERENCE_KEYS } from '../domain/preferences';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

type CaptureTimelineOrder = 'newest' | 'oldest';

function readCaptureOrder(): CaptureTimelineOrder {
  try {
    return localStorage.getItem(PREFERENCE_KEYS.captureTimelineOrder) === 'oldest' ? 'oldest' : 'newest';
  } catch {
    return 'newest';
  }
}

export function CaptureView({
  api,
  selectedDay,
  onDayChange,
  onSaved,
  showToast
}: {
  api: LifeLogApi;
  selectedDay: string;
  onDayChange: (dayKey: string) => void;
  onSaved: (dayKey: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
}) {
  const todayKey = currentDayKey(new Date(), api.settings.dayBoundaryHour);
  const [timelineOrder, setTimelineOrder] = useState<CaptureTimelineOrder>(readCaptureOrder);
  const [wideTimeline, setWideTimeline] = useState(
    () => window.matchMedia('(min-width: 901px)').matches
  );

  useEffect(() => {
    const refreshOrder = () => setTimelineOrder(readCaptureOrder());
    window.addEventListener(PREFERENCES_CHANGED_EVENT, refreshOrder);
    return () => window.removeEventListener(PREFERENCES_CHANGED_EVENT, refreshOrder);
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 901px)');
    const update = () => setWideTimeline(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const changeTimelineOrder = (next: CaptureTimelineOrder) => {
    setTimelineOrder(next);
    try {
      localStorage.setItem(PREFERENCE_KEYS.captureTimelineOrder, next);
    } catch {
      // The chosen order still applies for this open page when storage is unavailable.
    }
  };

  return (
    <div className="capture-view">
      <Composer api={api} onSaved={onSaved} showToast={showToast} />
      <div className="capture-timeline">
        <DayPanel
          api={api}
          dayKey={selectedDay}
          todayKey={todayKey}
          onDayChange={onDayChange}
          showToast={showToast}
          compact
          order={timelineOrder === 'newest' ? 'desc' : 'asc'}
          onOrderChange={(next) => changeTimelineOrder(next === 'desc' ? 'newest' : 'oldest')}
          stackedOverview={wideTimeline}
        />
      </div>
    </div>
  );
}
