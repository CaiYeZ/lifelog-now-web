import { useState } from 'react';
import { Headphones, Square } from 'lucide-react';
import { formatClock } from '../domain/time';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

/**
 * The current background is a device-local state, useful from every page.
 * Keeping it visible here means stopping a show never requires finding the composer.
 */
export function BackgroundDock({
  api,
  showToast,
  hideOnMobileCapture = false
}: {
  api: LifeLogApi;
  showToast: (message: string, tone?: ToastTone) => void;
  /** On phones the composer has its own compact background row; avoid covering it twice. */
  hideOnMobileCapture?: boolean;
}) {
  const [stopping, setStopping] = useState(false);
  const active = api.activeBackground;
  if (!active) return null;

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const entry = await api.stopBackground();
      if (entry) {
        showToast(`${formatClock(entry.observedAt, entry.offsetMinutes)} 截止 · 结束背景播放已记入。`);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setStopping(false);
    }
  };

  return (
    <div
      className={`background-dock ${hideOnMobileCapture ? 'background-dock-capture' : ''}`}
      role="status"
      aria-label={`背景播放中：${active.label}`}
    >
      <span className="background-dock-icon" aria-hidden="true"><Headphones size={17} /></span>
      <span className="background-dock-label">背景播放中</span>
      <strong title={active.label}>{active.label}</strong>
      <span className="background-dock-since">{formatClock(active.since, active.offsetMinutes)} 起 · 不计时</span>
      <button type="button" className="background-dock-stop" disabled={stopping} onClick={() => void stop()}>
        <Square size={11} fill="currentColor" /> {stopping ? '正在记下…' : '结束并记下'}
      </button>
    </div>
  );
}
