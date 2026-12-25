import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  CloudOff,
  Cloud,
  Download,
  PenLine,
  RefreshCw,
  Settings as SettingsIcon
} from 'lucide-react';
import { CaptureView } from './components/CaptureView';
import { BackgroundDock } from './components/BackgroundDock';
import { TodayView } from './components/TodayView';
import { ReviewView } from './components/ReviewView';
import { SettingsView } from './components/SettingsView';
import { Toast, type ToastMessage, type ToastTone } from './components/Toast';
import { currentDayKey, formatShortDate } from './domain/time';
import { useLifeLog } from './state/useLifeLog';

export type AppView = 'capture' | 'today' | 'review' | 'settings';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const NAV_ITEMS: { id: AppView; label: string; caption: string; icon: typeof PenLine }[] = [
  { id: 'capture', label: '落笔', caption: '写下此刻', icon: PenLine },
  { id: 'today', label: '今日', caption: '一天的一页', icon: CalendarDays },
  { id: 'review', label: '重读', caption: '和过去重逢', icon: BookOpen },
  { id: 'settings', label: '设置', caption: '同步与备份', icon: SettingsIcon }
];

export default function App() {
  const api = useLifeLog();
  const [view, setView] = useState<AppView>('capture');
  const [selectedDay, setSelectedDay] = useState(() =>
    currentDayKey(new Date(), api.settings.dayBoundaryHour)
  );
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [installer, setInstaller] = useState<BeforeInstallPromptEvent | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = 'success') => {
    setToast({ id: Date.now() + Math.random(), message, tone });
  }, []);

  useEffect(() => {
    const handlePrompt = (event: Event) => {
      event.preventDefault();
      setInstaller(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handlePrompt);
    return () => window.removeEventListener('beforeinstallprompt', handlePrompt);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [view]);

  const navigate = (next: AppView) => {
    if (next === 'today' && view === 'today') {
      setSelectedDay(currentDayKey(new Date(), api.settings.dayBoundaryHour));
    }
    setView(next);
  };

  const openDay = (dayKey: string) => {
    setSelectedDay(dayKey);
    setView('today');
  };

  const install = async () => {
    if (!installer) {
      showToast('请使用浏览器菜单里的「安装应用 / 添加到主屏幕」。', 'info');
      return;
    }
    await installer.prompt();
    const result = await installer.userChoice;
    if (result.outcome === 'accepted') {
      showToast('已开始安装「此刻」。');
      setInstaller(null);
    }
  };

  if (!api.ready) {
    return (
      <div className="splash" role="status">
        <div className="brand-seal brand-seal-large">记</div>
        <p>正在翻开你的本子…</p>
      </div>
    );
  }

  const todayKey = currentDayKey(new Date(), api.settings.dayBoundaryHour);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" type="button" onClick={() => navigate('capture')}>
          <span className="brand-seal">记</span>
          <span className="brand-copy">
            <strong>此刻</strong>
            <small>LIFELOG · 日子经过，就留下痕迹</small>
          </span>
        </button>

        <nav className="side-nav" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`side-nav-item ${view === item.id ? 'is-active' : ''}`}
                onClick={() => navigate(item.id)}
                aria-current={view === item.id ? 'page' : undefined}
              >
                <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.caption}</small>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <button className="sync-mini" type="button" onClick={() => navigate('settings')}>
            <span className="sync-mini-icon">
              {!api.online ? (
                <CloudOff size={18} />
              ) : api.syncing ? (
                <RefreshCw size={18} className="spin" />
              ) : api.connected ? (
                <Cloud size={18} />
              ) : (
                <Download size={18} />
              )}
            </span>
            <span>
              <strong>
                {!api.online
                  ? '离线 · 仍可记录'
                  : api.syncing
                    ? '正在同步…'
                    : api.connected
                      ? 'Drive 已连接'
                      : '记录保存在本机'}
              </strong>
              <small>
                {api.dirty && api.connected ? '有新记录待同步' : formatShortDate(todayKey)}
              </small>
            </span>
          </button>
          <p className="sidebar-motto">不用猜开始，<br />只记下这一刻。</p>
        </div>
      </aside>

      <div className="mobile-top">
        <button className="brand" type="button" onClick={() => navigate('capture')}>
          <span className="brand-seal">记</span>
          <span className="brand-copy">
            <strong>此刻</strong>
            <small>LIFELOG</small>
          </span>
        </button>
        <button
          type="button"
          className={`mobile-status ${api.online ? '' : 'is-offline'}`}
          onClick={() => navigate('settings')}
          aria-label="查看同步状态"
        >
          {api.syncing ? <RefreshCw size={16} className="spin" /> : api.online ? <Cloud size={16} /> : <CloudOff size={16} />}
          <span>{!api.online ? '离线' : api.syncing ? '同步中' : api.dirty && api.connected ? '待同步' : '本机'}</span>
        </button>
      </div>

      <main className="main">
        {api.storageError && (
          <div className="storage-warning" role="alert">
            本机记录库出现问题：{api.storageError}。请不要关闭页面，先到设置里尝试导出备份。
          </div>
        )}
        <BackgroundDock api={api} showToast={showToast} hideOnMobileCapture={view === 'capture'} />
        {view === 'capture' && (
          <CaptureView
            api={api}
            selectedDay={selectedDay}
            onDayChange={setSelectedDay}
            onSaved={(dayKey) => setSelectedDay(dayKey)}
            showToast={showToast}
          />
        )}
        {view === 'today' && (
          <TodayView
            api={api}
            dayKey={selectedDay}
            todayKey={todayKey}
            onDayChange={setSelectedDay}
            showToast={showToast}
          />
        )}
        {view === 'review' && (
          <ReviewView api={api} todayKey={todayKey} onOpenDay={openDay} />
        )}
        {view === 'settings' && (
          <SettingsView
            api={api}
            showToast={showToast}
            onInstall={install}
            canInstall={Boolean(installer)}
          />
        )}
      </main>

      <nav className="mobile-nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`mobile-nav-item ${view === item.id ? 'is-active' : ''}`}
              onClick={() => navigate(item.id)}
              aria-current={view === item.id ? 'page' : undefined}
            >
              <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {toast && <Toast toast={toast} onDismiss={() => setToast(null)} />}
    </div>
  );
}
