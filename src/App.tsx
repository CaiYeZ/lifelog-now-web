import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CalendarDays,
  CloudOff,
  Cloud,
  PenLine,
  RefreshCw,
  Settings as SettingsIcon
} from 'lucide-react';
import { CaptureView } from './components/CaptureView';
import { BackgroundDock } from './components/BackgroundDock';
import { TodayView } from './components/TodayView';
import { ReviewView, type ReviewReturn } from './components/ReviewView';
import { SettingsView } from './components/SettingsView';
import { Toast, type ToastMessage, type ToastTone } from './components/Toast';
import { currentDayKey, formatShortDate, formatDayTitle, parseDateKey } from './domain/time';
import { useLifeLog } from './state/useLifeLog';

export type AppView = 'capture' | 'today' | 'review' | 'settings';

interface DayHighlight {
  dayKey: string;
  entryId?: string;
  query?: string;
}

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

function readRoute(): { view: AppView; dayKey: string | null; query: string } {
  const [path, search = ''] = window.location.hash.replace(/^#\/?/, '').split('?');
  const match = /^([a-z]+)(?:\/(\d{4}-\d{2}-\d{2}))?\/?$/.exec(path);
  const view = match && ['capture', 'today', 'review', 'settings'].includes(match[1])
    ? (match[1] as AppView)
    : 'capture';
  let dayKey: string | null = null;
  if (match?.[2]) {
    try {
      parseDateKey(match[2]);
      dayKey = match[2];
    } catch {
      dayKey = null;
    }
  }
  // Generated dated URLs follow today. Explicit links and review results stay pinned.
  if (dayKey && window.history.state?.followingDay === dayKey) dayKey = null;
  return { view, dayKey, query: new URLSearchParams(search).get('q') ?? '' };
}

export default function App() {
  const api = useLifeLog();
  const [initialRoute] = useState(readRoute);
  const [view, setView] = useState<AppView>(initialRoute.view);
  const [reviewReturn, setReviewReturn] = useState<ReviewReturn | null>(null);
  const [reviewQuery, setReviewQuery] = useState(initialRoute.query);
  const boundary = api.settings.dayBoundaryHour;
  const [todayKey, setTodayKey] = useState(() => currentDayKey(new Date(), boundary));
  const [pinnedDay, setPinnedDay] = useState(initialRoute.dayKey);
  const selectedDay = pinnedDay ?? todayKey;

  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setTodayKey(currentDayKey(now, boundary));
      timer = window.setTimeout(refresh, 60000 - now.getTime() % 60000);
    };
    refresh();
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [boundary]);
  const [dayHighlight, setDayHighlight] = useState<DayHighlight | null>(null);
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
    const root = document.documentElement;
    const useKeyboardFocus = (event: KeyboardEvent) => {
      if ([
        'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
        'Home', 'End', 'PageUp', 'PageDown'
      ].includes(event.key)) {
        root.dataset.inputModality = 'keyboard';
      }
    };
    const usePointerFocus = () => {
      root.dataset.inputModality = 'pointer';
    };
    document.addEventListener('keydown', useKeyboardFocus, true);
    window.addEventListener('pointerdown', usePointerFocus, true);
    return () => {
      document.removeEventListener('keydown', useKeyboardFocus, true);
      window.removeEventListener('pointerdown', usePointerFocus, true);
    };
  }, []);

  useEffect(() => {
    // Accept old shared search links without keeping the term in the address bar.
    if (view === 'review' && window.location.hash.includes('?')) {
      window.history.replaceState(null, '', '#/review');
    }
    // Consume the in-memory bookmark once. Measure the card in the new layout.
    if (view === 'review' && reviewReturn) {
      setReviewReturn(null);
      const card = document.querySelector<HTMLElement>(
        `[data-review-key="${CSS.escape(reviewReturn.key)}"]`
      );
      if (card) {
        card.focus({ preventScroll: true });
        const rect = card.getBoundingClientRect();
        const top = Math.min(reviewReturn.top, Math.max(0, innerHeight - rect.height - 90));
        window.scrollBy({ top: rect.top - top, behavior: 'instant' });
        return;
      }
    }
    // Reset immediately on a view change. A lingering smooth scroll would
    // fight later in-page motion such as opening a month.
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [view]);

  useEffect(() => {
    const titles: Record<AppView, string> = {
      capture: '落笔',
      today: '今日',
      review: '重读',
      settings: '设置'
    };
    document.title = view === 'today'
      ? `${formatDayTitle(selectedDay)} · 此刻`
      : `${titles[view]} · 此刻 Lifelog`;
  }, [selectedDay, view]);

  useEffect(() => {
    const syncFromUrl = () => {
      const route = readRoute();
      setView(route.view);
      if (route.view === 'today' || route.view === 'capture') setPinnedDay(route.dayKey);
      if (route.view === 'review' && route.query) setReviewQuery(route.query);
    };
    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener('hashchange', syncFromUrl);
    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener('hashchange', syncFromUrl);
    };
  }, []);

  const writeRoute = useCallback((
    nextView: AppView,
    dayKey: string | null,
    replace = false
  ) => {
    const dated = nextView === 'capture' || nextView === 'today';
    const date = dayKey ?? todayKey;
    const state = dated && !dayKey ? { followingDay: date } : null;
    const hash = dated
      ? `#/${nextView}/${date}`
      : `#/${nextView}`;
    window.history[replace || window.location.hash === hash ? 'replaceState' : 'pushState'](state, '', hash);
  }, [todayKey]);

  useEffect(() => {
    if (window.history.state?.followingDay && window.history.state.followingDay !== todayKey) {
      const route = readRoute();
      if (!route.dayKey) writeRoute(route.view, null, true);
    }
  }, [todayKey, view, pinnedDay, writeRoute]);

  const navigate = (next: AppView) => {
    const day = next === 'today' && view === 'today' ? null : pinnedDay;
    setPinnedDay(day);
    setView(next);
    setDayHighlight(null);
    writeRoute(next, day);
  };

  const changeDay = (dayKey: string | null, replace = true) => {
    setPinnedDay(dayKey);
    setDayHighlight(null);
    if (view === 'capture' || view === 'today') writeRoute(view, dayKey, replace);
  };

  const openDay = useCallback((dayKey: string, target: Omit<DayHighlight, 'dayKey'> = {}) => {
    setPinnedDay(dayKey);
    setView('today');
    setDayHighlight(target.entryId || target.query ? { dayKey, ...target } : null);
    writeRoute('today', dayKey);
  }, [writeRoute]);

  useEffect(() => {
    if (!window.location.hash) writeRoute(initialRoute.view, pinnedDay, true);
    // Only fill the initial URL; later route changes go through the handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const quickSync = async () => {
    if (api.syncing) return;
    if (!api.online) {
      showToast('当前离线。记录已保存在本机，联网后再点这里同步。', 'info');
      return;
    }
    if (!api.settings.googleClientId.trim()) {
      showToast('先到设置里填写 Google Drive 同步配置，再回来一键同步。', 'info');
      navigate('settings');
      return;
    }
    try {
      const result = await api.syncWithDrive();
      if (result.partialMessage) {
        showToast(result.partialMessage, 'info');
        return;
      }
      showToast(
        result.conflicts
          ? `同步完成，保留了 ${result.conflicts} 处并行修改。`
          : '同步完成：本机已与 Google Drive 对齐。'
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  if (api.storageError) {
    return (
      <main className="splash">
        <div className="brand-seal brand-seal-large">记</div>
        <div className="storage-warning" role="alert">
          <strong>无法确认本机记录，已暂停写入和同步。</strong>
          <p>记录库加载失败，请重试。若仍无法打开，请勿清除浏览器数据。</p>
          <p>{api.storageError}</p>
        </div>
        <button type="button" className="primary-button" onClick={() => window.location.reload()}>
          重新打开记录库
        </button>
      </main>
    );
  }

  if (!api.ready) {
    return (
      <div className="splash" role="status">
        <div className="brand-seal brand-seal-large">记</div>
        <p>正在翻开你的本子…</p>
      </div>
    );
  }

  const hasDriveConfig = Boolean(api.settings.googleClientId.trim());
  const syncButtonTitle = !api.online
    ? '离线 · 仍可记录'
    : api.syncing
      ? '正在同步…'
      : api.connected
        ? '立即同步'
        : hasDriveConfig
          ? '连接并同步'
          : '设置同步';
  const syncButtonCaption = !api.online
    ? '联网后点此同步'
    : api.syncing
      ? '正在与 Drive 交换快照'
      : api.connected
        ? api.dirty
          ? '有新记录待同步'
          : api.settings.lastSyncAt
            ? `上次同步 ${formatShortDate(currentDayKey(new Date(api.settings.lastSyncAt), 0))}`
            : '点击立即同步'
        : hasDriveConfig
          ? '点击快速连接 Drive'
          : '先配置 Google Drive';

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          const main = document.getElementById('main-content');
          main?.focus({ preventScroll: true });
          main?.scrollIntoView({ block: 'start' });
        }}
      >
        跳到主要内容
      </a>
      <aside className="sidebar">
        <button className="brand" type="button" onClick={() => navigate('capture')}>
          <span className="brand-seal">记</span>
          <span className="brand-copy">
            <strong>此刻</strong>
            <small className="brand-subtitle">
              <span className="brand-wordmark">LIFELOG</span>
              <span className="brand-tagline">日子经过，就留下痕迹</span>
            </small>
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
          <button
            className="sync-mini"
            type="button"
            onClick={() => void quickSync()}
            disabled={api.syncing}
            title={syncButtonCaption}
            aria-label={`${syncButtonTitle}：${syncButtonCaption}`}
          >
            <span className="sync-mini-icon">
              {!api.online ? (
                <CloudOff size={18} />
              ) : api.syncing ? (
                <RefreshCw size={18} className="spin" />
              ) : hasDriveConfig ? (
                <RefreshCw size={18} />
              ) : (
                <SettingsIcon size={18} />
              )}
            </span>
            <span>
              <strong>{syncButtonTitle}</strong>
              <small>{syncButtonCaption}</small>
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
          onClick={() => void quickSync()}
          disabled={api.syncing}
          title={syncButtonCaption}
          aria-label={`${syncButtonTitle}：${syncButtonCaption}`}
        >
          {api.syncing ? <RefreshCw size={16} className="spin" /> : api.online ? <Cloud size={16} /> : <CloudOff size={16} />}
          <span>
            {!api.online
              ? '离线'
              : api.syncing
                ? '同步中'
                : api.connected
                  ? '立即同步'
                  : hasDriveConfig
                    ? '连接同步'
                    : '设置同步'}
          </span>
        </button>
      </div>

      <main className="main" id="main-content" tabIndex={-1}>
        <BackgroundDock api={api} showToast={showToast} hideOnMobileCapture={view === 'capture'} />
        {view === 'capture' && (
          <CaptureView
            api={api}
            onSaved={(dayKey) => {
              changeDay(dayKey === currentDayKey(new Date(), boundary) ? null : dayKey);
            }}
            showToast={showToast}
          />
        )}
        {view === 'today' && (
          <TodayView
            api={api}
            dayKey={selectedDay}
            todayKey={todayKey}
            onDayChange={changeDay}
            showToast={showToast}
            onOpenReview={() => navigate('review')}
            focusEntryId={dayHighlight?.dayKey === selectedDay ? dayHighlight.entryId : undefined}
            highlightQuery={dayHighlight?.dayKey === selectedDay ? dayHighlight.query : undefined}
          />
        )}
        {view === 'review' && (
          <ReviewView
            api={api}
            todayKey={todayKey}
            restore={reviewReturn}
            onRemember={setReviewReturn}
            query={reviewQuery}
            onQueryChange={setReviewQuery}
            onOpenDay={openDay}
          />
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
