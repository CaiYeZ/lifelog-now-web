import { Composer } from './Composer';
import { DayPanel } from './DayPanel';
import { currentDayKey } from '../domain/time';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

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
        />
      </div>
    </div>
  );
}
