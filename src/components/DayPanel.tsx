import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react';
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Feather,
  Footprints,
  Headphones,
  History,
  Hourglass,
  MapPin,
  Pencil,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import { cleanDraft, normalizeSingleLine, parseItems } from '../domain/entries';
import {
  chronologicalPreviousLocations,
  orderDayEntries
} from '../domain/timeline';
import { compareRevision } from '../domain/revisionDiff';
import { applyTyporaSmartDashes } from '../domain/typography';
import {
  formatClock,
  formatDateTime,
  formatDayTitle,
  localPseudoDate,
  relativeDayLabel,
  shiftDateKey
} from '../domain/time';
import {
  BACKGROUND_KIND_LABEL,
  backgroundKindOf,
  MODE_HINT,
  MODE_LABEL,
  type Entry,
  type LogMode,
  type RevisionSnapshot
} from '../domain/types';
import { readAgenda, updateAgenda } from '../state/agenda';
import { discardEdit, pendingEdits, startEdit, storeEdit, type EntryEdit } from '../state/entryEdit';
import type { LifeLogApi } from '../state/useLifeLog';
import { LegacyDocumentView } from './LegacyDocumentView';
import { RichText } from './RichText';
import type { ToastTone } from './Toast';

const TIMELINE_PAGE_SIZE = 40;
const AGENDA_WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function agendaPeriod(entry: Entry): string {
  const hour = localPseudoDate(entry.observedAt, entry.offsetMinutes).getUTCHours();
  if (hour < 5) return '凌晨';
  if (hour < 12) return '上午';
  if (hour < 14) return '中午';
  if (hour < 18) return '下午';
  return '晚上';
}

function agendaSummary(entry: Entry): string {
  if (entry.items.length > 0) return entry.items.join(' · ');
  return entry.background?.trim()
    || entry.note.split(/\r?\n/).find((line) => line.trim())
    || '（空记录）';
}

function ModeBadge({ mode }: { mode: LogMode }) {
  return (
    <span className={`mode-badge mode-badge-${mode}`} title={MODE_HINT[mode]}>
      {MODE_LABEL[mode]}
    </span>
  );
}

function RevisionPreview({ revision }: { revision: RevisionSnapshot }) {
  return (
    <div className="history-version-body">
      {revision.items.length > 0 && (
        <ul>
          {revision.items.map((item, index) => <li key={`${item}-${index}`}><RichText text={item} /></li>)}
        </ul>
      )}
      {revision.background && (
        <p className="history-background">
          {BACKGROUND_KIND_LABEL[backgroundKindOf(revision.backgroundKind)]}：<RichText text={revision.background} />
        </p>
      )}
      {revision.note && <blockquote><RichText text={revision.note} /></blockquote>}
      {revision.deletedAt !== null && <p className="history-deleted">这一版曾删除该记录</p>}
    </div>
  );
}

function RevisionDiffView({
  revision,
  current
}: {
  revision: RevisionSnapshot;
  current: Entry;
}) {
  const diff = compareRevision(revision, current);
  return (
    <div className="revision-diff">
      <span className="revision-diff-title">与现在的版本相比</span>
      {!diff.hasChanges ? (
        <p className="revision-diff-same">文字内容相同</p>
      ) : (
        <div className="revision-diff-lines">
          {diff.itemLines.map((line, index) => (
            <p key={`item-${index}`} className={`revision-diff-line is-${line.kind}`}>
              <span aria-hidden="true">{line.kind === 'added' ? '+' : '−'}</span>
              <RichText text={line.text || '（空）'} />
            </p>
          ))}
          {diff.noteLines.map((line, index) => (
            <p key={`note-${index}`} className={`revision-diff-line is-note is-${line.kind}`}>
              <span aria-hidden="true">{line.kind === 'added' ? '+' : '−'}</span>
              <RichText text={line.text || '（空行）'} />
            </p>
          ))}
          {diff.backgroundChanged && (
            <p className="revision-diff-field">
              背景或等待：{applyTyporaSmartDashes(diff.backgroundBefore) || '未记录'} → {applyTyporaSmartDashes(diff.backgroundAfter) || '未记录'}
            </p>
          )}
          {diff.locationChanged && (
            <p className="revision-diff-field">
              地点：{applyTyporaSmartDashes(diff.locationBefore) || '未记录'} → {applyTyporaSmartDashes(diff.locationAfter) || '未记录'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function DayPanel({
  api,
  dayKey,
  todayKey,
  onDayChange,
  onOpenReview,
  showToast,
  focusEntryId,
  highlightQuery = '',
  agendaMode = false
}: {
  api: LifeLogApi;
  dayKey: string;
  todayKey: string;
  onDayChange: (key: string | null) => void;
  onOpenReview: () => void;
  showToast: (message: string, tone?: ToastTone) => void;
  focusEntryId?: string;
  highlightQuery?: string;
  /** Today: one scan-friendly agenda grouped by time of day. */
  agendaMode?: boolean;
}) {
  const [edit, setEdit] = useState<EntryEdit | null>(null);
  const editBase = edit?.base;
  const savedEdits = useMemo(() => editBase ? [] : pendingEdits(dayKey), [dayKey, editBase]);
  const [editStorageError, setEditStorageError] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteBase, setDeleteBase] = useState<Entry | null>(null);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [timelineLimit, setTimelineLimit] = useState(TIMELINE_PAGE_SIZE);
  const [routeExpanded, setRouteExpanded] = useState(false);
  const [agendaOpenId, setAgendaOpenId] = useState<string | null>(null);
  const [collapsedPeriods, setCollapsedPeriods] = useState(() => new Set<string>());

  useLayoutEffect(() => {
    setEdit(null);
    setDeleteBase(null);
    setHistoryOpenId(null);
    setEditError(null);
    setTimelineLimit(TIMELINE_PAGE_SIZE);
    const saved = readAgenda(dayKey);
    setRouteExpanded(false);
    setAgendaOpenId(saved.open);
    setCollapsedPeriods(new Set(saved.folded.map(period => dayKey + ':' + period)));
  }, [dayKey]);

  const chronologicalDayEntries = useMemo(
    () => api.entries.filter((entry) => entry.deletedAt === null && entry.dayKey === dayKey),
    [api.entries, dayKey]
  );
  const dayEntries = useMemo(
    () => orderDayEntries(chronologicalDayEntries, 'asc'),
    [chronologicalDayEntries]
  );
  const previousLocationById = useMemo(
    () => chronologicalPreviousLocations(chronologicalDayEntries),
    [chronologicalDayEntries]
  );
  const legacyDocument = useMemo(
    () => api.legacyDocuments.find((document) => document.dayKey === dayKey),
    [api.legacyDocuments, dayKey]
  );
  const dayPicker = useRef<HTMLDialogElement>(null);
  const canGoNext = dayKey < todayKey;
  const visibleDayEntries = dayEntries.slice(0, timelineLimit);
  // Keep the form mounted if a peer deletes the row or pushes it beyond this page.
  const pinned = editBase?.dayKey === dayKey ? editBase : null;
  const editMissing = pinned && !dayEntries.some(entry => entry.id === pinned.id);
  if (pinned && !visibleDayEntries.some(entry => entry.id === pinned.id)) {
    visibleDayEntries.push(pinned);
  }

  useEffect(() => {
    const saved = readAgenda(dayKey);
    if (saved.open && !dayEntries.some(entry => entry.id === saved.open)) {
      updateAgenda(dayKey, row => {
        if (row.open === saved.open) row.open = null;
      });
      setAgendaOpenId(current => current === saved.open ? null : current);
    }
  }, [dayEntries, dayKey]);

  useEffect(() => {
    // Only explicit navigation may load more pages. A remembered row opens when rendered.
    if (!focusEntryId) return;
    const targetIndex = dayEntries.findIndex((entry) => entry.id === focusEntryId);
    if (targetIndex >= timelineLimit) {
      setTimelineLimit(Math.ceil((targetIndex + 1) / TIMELINE_PAGE_SIZE) * TIMELINE_PAGE_SIZE);
    }
  }, [dayEntries, focusEntryId, timelineLimit]);

  const focusedEntry = agendaMode && focusEntryId ? dayEntries.find(entry => entry.id === focusEntryId) : undefined;
  const focusedPeriod = focusedEntry ? `${dayKey}:${agendaPeriod(focusedEntry)}` : null;
  useEffect(() => {
    if (!focusedPeriod || !focusEntryId) return;
    setCollapsedPeriods(current => {
      if (!current.has(focusedPeriod)) return current;
      const next = new Set(current);
      next.delete(focusedPeriod);
      return next;
    });
    setAgendaOpenId(focusEntryId);
  }, [focusedPeriod, focusEntryId]);

  useEffect(() => {
    if (!deleteBase) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDeleteBase(null);
    };
    document.addEventListener('keydown', cancel);
    return () => document.removeEventListener('keydown', cancel);
  }, [deleteBase]);

  useEffect(() => {
    if (!focusEntryId) return;
    const timer = window.setTimeout(() => {
      document.getElementById(`entry-${focusEntryId}`)?.scrollIntoView({
        block: 'center',
        behavior: 'auto'
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [dayEntries, dayKey, focusEntryId, timelineLimit]);

  const changeEdit = (field: 'items' | 'note' | 'location' | 'background', value: string) => {
    if (!edit) return;
    const next = { ...edit, [field]: value };
    try {
      setEdit(storeEdit(edit, next));
      setEditStorageError(false);
    } catch {
      setEdit(next);
      setEditStorageError(true);
    }
  };

  const closeEdit = () => {
    if (!edit) return;
    try {
      discardEdit(edit);
    } catch {
      showToast('本机修改草稿未能清除。', 'error');
    }
    setEdit(null);
  };

  const beginEdit = (entry: Entry, saved?: EntryEdit) => {
    setHistoryOpenId(null);
    if (saved) {
      setCollapsedPeriods(current => {
        const next = new Set(current);
        next.delete(dayKey + ':' + agendaPeriod(entry));
        return next;
      });
    }
    onDayChange(dayKey); // Keep an active edit on its original day across rollover.
    setEdit(saved ?? startEdit(entry));
    setEditStorageError(false);
    setEditError(null);
    setDeleteBase(null);
  };

  const saveEdit = async (event: FormEvent) => {
    event.preventDefault();
    const original = editBase;
    if (!edit || !original || working || editMissing) return;
    const draft = cleanDraft({
      mode: original.mode,
      items: parseItems(edit.items),
      note: edit.note,
      background: normalizeSingleLine(edit.background) || null,
      backgroundKind: original.backgroundKind,
      location: normalizeSingleLine(edit.location, 80) || null
    });
    if (draft.items.length === 0 && !draft.note && !draft.background) {
      setEditError('内容不能全部留空。如不再需要，请删除这一条。');
      return;
    }
    setWorking(true);
    setEditError(null);
    try {
      await api.editExisting(original, draft);
      closeEdit();
      showToast('文字已更新，原来的记录时刻没有改变。');
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  };

  const restoreRevision = async (entry: Entry, revision: RevisionSnapshot) => {
    if (working) return;
    setWorking(true);
    try {
      await api.editExisting(entry, {
        mode: entry.mode,
        items: [...revision.items],
        note: revision.note,
        background: revision.background,
        backgroundKind: revision.backgroundKind,
        location: revision.location
      });
      setHistoryOpenId(null);
      showToast('旧版本的内容已恢复，原记录时刻和之后的版本都还在。');
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setWorking(false);
    }
  };

  const confirmDelete = async (base: Entry) => {
    if (working) return;
    setWorking(true);
    try {
      const removed = await api.removeExisting(base);
      setAgendaOpenId((current) => (current === base.id ? null : current));
      showToast(removed ? '这一条已删除。' : '这条记录已经不存在。');
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setDeleteBase(null);
      setWorking(false);
    }
  };

  const periodCounts = new Map<string, number>();
  const agendaPeriodById = new Map<string, string>();
  if (agendaMode) {
    let previousPeriod = '';
    for (const entry of dayEntries) {
      const period = agendaPeriod(entry);
      periodCounts.set(period, (periodCounts.get(period) ?? 0) + 1);
      if (period !== previousPeriod) {
        agendaPeriodById.set(entry.id, period);
        previousPeriod = period;
      }
    }
  }
  const [agendaYear, agendaMonth, agendaDayNumber] = dayKey.split('-');
  const agendaWeekday = AGENDA_WEEKDAYS[new Date(`${dayKey}T00:00:00Z`).getUTCDay()] ?? '';
  const agendaRoute = useMemo(() => {
    const stops: string[] = [];
    for (const entry of dayEntries) {
      if (entry.location && entry.location !== stops[stops.length - 1]) stops.push(entry.location);
    }
    return stops;
  }, [dayEntries]);
  const toggleAgendaEntry = (id: string) => {
    setDeleteBase(null);
    const open = agendaOpenId === id ? null : id;
    setAgendaOpenId(open);
    updateAgenda(dayKey, row => {
      row.open = open;
      // A search or recovered edit may have temporarily revealed this period.
      const entry = dayEntries.find(item => item.id === id);
      if (entry) row.folded = row.folded.filter(period => period !== agendaPeriod(entry));
    });
  };

  const togglePeriod = (key: string, button: HTMLButtonElement) => {
    button.focus({ preventScroll: true });
    const period = key.slice(dayKey.length + 1);
    updateAgenda(dayKey, row => {
      row.folded = row.folded.filter(item => item !== period);
      if (!collapsedPeriods.has(key)) row.folded.push(period);
    });
    setCollapsedPeriods(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    // Keep the heading and the first two rows in view without moving an already visible heading.
    requestAnimationFrame(() => {
      if (document.activeElement !== button) return;
      const box = button.getBoundingClientRect();
      const space = button.getAttribute('aria-expanded') === 'true' ? 112 : 12;
      if (box.top < 12 || box.bottom + space > window.innerHeight) {
        button.scrollIntoView({
          block: 'center',
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
        });
      }
    });
  };

  return (
      <section className="day-panel" aria-label={`${dayKey} 的记录`}>
      {agendaMode ? (
        <>
          <header className="day-nav agenda-day-nav" data-day-digits={String(Number(agendaDayNumber)).length}>
            <div className="agenda-date">
              <strong className="agenda-day-number">{Number(agendaDayNumber)}</strong>
              <div className="agenda-date-copy">
                <span className="agenda-year-month">{Number(agendaYear)}年{Number(agendaMonth)}月</span>
                <h2>{agendaWeekday}</h2>
                <button
                  type="button"
                  className="agenda-pick-day"
                  aria-label={`选择归属日，当前 ${dayKey}`}
                  aria-haspopup="dialog"
                  title="选择归属日"
                  onClick={() => {
                    const dialog = dayPicker.current;
                    if (!dialog) return;
                    dialog.querySelector('form')?.reset();
                    dialog.showModal();
                  }}
                >
                  <CalendarDays size={15} aria-hidden="true" />
                </button>
              </div>
              <div className="agenda-date-meta">
                <span className="agenda-date-count">
                  {relativeDayLabel(dayKey, todayKey)} · {dayEntries.length} 条记录
                </span>
                {agendaRoute.length > 4 && (
                  <button
                    type="button"
                    className="agenda-route-toggle"
                    aria-expanded={routeExpanded}
                    aria-controls="agenda-route"
                    onClick={() => setRouteExpanded(open => !open)}
                  >
                    {routeExpanded ? '收起' : '展开'}地点 · {agendaRoute.length} 站
                  </button>
                )}
                {agendaRoute.length > 0 && (
                  <span id="agenda-route" className="agenda-date-route" aria-label={`当日地点：${agendaRoute.join(' 到 ')}`}>
                    <MapPin size={12} aria-hidden="true" />
                    {agendaRoute.map((stop, index) => {
                      const last = index === agendaRoute.length - 1;
                      return (
                        <Fragment key={`${stop}-${index}`}>
                          {index > 0 && (
                            <svg className="agenda-route-arrow" viewBox="0 0 32 10" aria-hidden="true">
                              <path d="M1 5h28M24 1l6 4-6 4" />
                            </svg>
                          )}
                          <span className={`agenda-route-stop${last && agendaRoute.length > 1 ? ' is-destination' : ''}`}>
                            {applyTyporaSmartDashes(stop)}
                          </span>
                        </Fragment>
                      );
                    })}
                  </span>
                )}
              </div>
            </div>
            <div className="day-nav-actions">
              <button type="button" className="agenda-review" onClick={onOpenReview}>
                <Footprints size={13} aria-hidden="true" />
                <span>查看今年足迹</span>
              </button>
              <button
                type="button"
                className="round-icon-button subtle"
                onClick={() => onDayChange(shiftDateKey(dayKey, -1))}
                aria-label="前一天"
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                className="today-jump-button"
                onClick={() => onDayChange(null)}
                aria-label="回到今天"
                title="回到今天"
              >
                今天
              </button>
              <button
                type="button"
                className="round-icon-button subtle"
                onClick={() => onDayChange(shiftDateKey(dayKey, 1))}
                disabled={!canGoNext}
                aria-label="后一天"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </header>
          <dialog ref={dayPicker} className="agenda-picker" aria-labelledby="agenda-picker-label">
            <form onSubmit={event => {
              event.preventDefault();
              const input = event.currentTarget.querySelector('input');
              if (!input?.validity.valid || !input.value || input.value > todayKey) return;
              dayPicker.current?.close();
              onDayChange(input.value === todayKey ? null : input.value);
            }}>
              <label id="agenda-picker-label" htmlFor="agenda-day">选择归属日</label>
              <input id="agenda-day" type="date" required defaultValue={dayKey} max={todayKey} />
              <button type="button" className="soft-button" onClick={() => dayPicker.current?.close()}>取消</button>
              <button type="submit" className="primary-button">前往</button>
            </form>
          </dialog>
        </>
      ) : (
        <header className="day-nav">
          <button
            type="button"
            className="round-icon-button"
            onClick={() => onDayChange(shiftDateKey(dayKey, -1))}
            aria-label="前一天"
          >
            <ChevronLeft size={19} />
          </button>
          <div className="day-nav-title">
            <span className="eyebrow">{relativeDayLabel(dayKey, todayKey).toUpperCase()}</span>
            <h2>{formatDayTitle(dayKey)}</h2>
          </div>
          <div className="day-nav-actions">
            {dayKey !== todayKey && (
              <button type="button" className="soft-button small" onClick={() => onDayChange(null)}>
                回去今天
              </button>
            )}
            <button
              type="button"
              className="round-icon-button"
              onClick={() => onDayChange(shiftDateKey(dayKey, 1))}
              disabled={!canGoNext}
              aria-label="后一天"
            >
              <ChevronRight size={19} />
            </button>
          </div>
        </header>
      )}

      {savedEdits.map(saved => (
        <button key={saved.key} type="button" className="soft-button"
          style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
          onClick={() => beginEdit(saved.base, saved)}>
          继续未保存的修改 · {formatClock(saved.base.observedAt, saved.base.offsetMinutes)}
          {' '}{(saved.items || saved.note || saved.background || saved.location).slice(0, 16)}
        </button>
      ))}

      {legacyDocument && (
        <LegacyDocumentView
          document={legacyDocument}
          query={highlightQuery}
          onDelete={async (base) => {
            const removed = await api.removeLegacyDocument(base);
            if (removed) showToast('历史原稿已删除。');
          }}
        />
      )}
      {legacyDocument && dayEntries.length > 0 && (
        <div className="records-divider"><span>新版记录</span></div>
      )}
      {visibleDayEntries.length === 0 && !legacyDocument ? (
        <div className="empty-day">
          <Feather size={32} strokeWidth={1.5} aria-hidden="true" />
          <h3>这一页还空着</h3>
          <p>{dayKey === todayKey ? '日子还没有写完。回到「落笔」，记下第一件小事。' : '这一天没有留下记录。空白的日子，也可以只是被好好地过完。'}</p>
        </div>
      ) : visibleDayEntries.length > 0 ? (
        <div>
            <ol className="timeline">
            {visibleDayEntries.map((entry) => {
            const isEditing = edit && edit.base.id === entry.id;
            const previousLocation = previousLocationById.get(entry.id) ?? null;
            const agendaOpen = agendaMode && agendaOpenId === entry.id;
            const periodHeading = agendaMode ? agendaPeriodById.get(entry.id) : undefined;
            const periodKey = agendaMode ? `${dayKey}:${periodHeading ?? agendaPeriod(entry)}` : '';
            const collapsed = collapsedPeriods.has(periodKey);
            return (
              <Fragment key={entry.id}>
                {periodHeading && (
                  <li className="agenda-period">
                    <button
                      type="button"
                      className="period-toggle"
                      aria-expanded={!collapsed}
                      onClick={event => togglePeriod(periodKey, event.currentTarget)}
                    >
                      <span>{periodHeading}</span><small>{periodCounts.get(periodHeading)} 条</small>
                    </button>
                  </li>
                )}
                <li hidden={collapsed} className={`timeline-item timeline-${entry.mode} ${agendaMode ? `agenda-item ${agendaOpen ? 'is-open' : ''}` : ''}`}>
                <div className="timeline-rail" aria-hidden="true">
                  <span className="timeline-dot" />
                </div>
                <article
                  id={`entry-${entry.id}`}
                  className={`timeline-card ${focusEntryId === entry.id ? 'is-search-hit' : ''}`}
                  tabIndex={focusEntryId === entry.id ? -1 : undefined}
                  onClick={agendaMode && !isEditing ? (event) => {
                    const target = event.target as HTMLElement;
                    const interactive = target.closest('button, a, input, textarea, select, label, .history-panel, .agenda-actions, .agenda-delete-confirm');
                    if (interactive && !interactive.classList.contains('agenda-row')) return;
                    if (window.getSelection()?.toString().trim()) return;
                    toggleAgendaEntry(entry.id);
                  } : undefined}
                >
                  {isEditing ? (
                    <form className="edit-form" onSubmit={saveEdit}>
                      <div className="edit-form-head">
                        <div>
                          <span className="edit-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</span>
                          <ModeBadge mode={entry.mode} />
                          {entry.backfilled && (
                            <span className="backfill-badge" title="事后补记：记录时刻是所选的过去时刻">补记</span>
                          )}
                        </div>
                        <button type="button" className="round-icon-button subtle" disabled={working} onClick={closeEdit} aria-label="取消修改">
                          <X size={17} />
                        </button>
                      </div>
                      <p className="edit-note">只修改文字。原来的记录时刻与「{MODE_LABEL[entry.mode]}」含义不会改变。</p>
                      <label className="edit-label" htmlFor={`edit-items-${entry.id}`}>事项（一行一件）</label>
                      <textarea
                        id={`edit-items-${entry.id}`}
                        autoFocus
                        className="edit-items-input"
                        rows={Math.max(3, entry.items.length + 1)}
                        wrap="off"
                        readOnly={working}
                        value={edit.items}
                        onChange={(event) => changeEdit('items', event.target.value)}
                      />
                      <label className="edit-label" htmlFor={`edit-background-${entry.id}`}>附记背景或等待（可选）</label>
                      <input
                        id={`edit-background-${entry.id}`}
                        type="text"
                        readOnly={working}
                        value={edit.background}
                        onChange={(event) => changeEdit('background', event.target.value)}
                        placeholder="留空表示这条不附记背景"
                      />
                      <label className="edit-label" htmlFor={`edit-location-${entry.id}`}>地点（可选）</label>
                      <input
                        id={`edit-location-${entry.id}`}
                        type="text"
                        readOnly={working}
                        value={edit.location}
                        onChange={(event) => changeEdit('location', event.target.value)}
                      />
                      <label className="edit-label" htmlFor={`edit-note-${entry.id}`}>感想</label>
                      <textarea
                        id={`edit-note-${entry.id}`}
                        rows={3}
                        readOnly={working}
                        value={edit.note}
                        onChange={(event) => changeEdit('note', event.target.value)}
                        placeholder="可选"
                      />
                      {editStorageError && <p className="form-error" role="alert">修改草稿暂时无法保存到本机，请先复制内容再离开。</p>}
                      {editMissing ? (
                        <p className="form-error" role="alert">这条记录已删除或已移出当天。请先复制草稿，再取消修改。</p>
                      ) : editError && <p className="form-error" role="alert">{editError}</p>}
                      <div className="edit-actions">
                        <button type="button" className="soft-button" disabled={working} onClick={closeEdit}>取消</button>
                        <button type="submit" className="primary-button compact-button" disabled={working || !!editMissing}>
                          <Check size={17} /> {working ? '保存中…' : '保存修改'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      {agendaMode && (
                        <button
                          type="button"
                          className="agenda-row"
                          aria-expanded={agendaOpen}
                          aria-label={`${formatClock(entry.observedAt, entry.offsetMinutes)} ${MODE_LABEL[entry.mode]} ${agendaSummary(entry)}${entry.backfilled ? '（补记）' : ''}`}
                        >
                          <time className="agenda-row-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</time>
                          <span className="agenda-node" title={MODE_LABEL[entry.mode]} aria-hidden="true" />
                          <span className="agenda-row-main">
                            <span className="agenda-row-summary">
                              <RichText text={agendaSummary(entry)} query={highlightQuery} links={false} />
                              {entry.backfilled && (
                                <span className="backfill-badge agenda-backfill-badge" title="事后补记：记录时刻是所选的过去时刻">补记</span>
                              )}
                            </span>
                          </span>
                        </button>
                      )}
                      {agendaOpen && (
                        <div className="agenda-actions" role="group" aria-label="记录操作">
                          <button type="button" aria-label="修改" title="修改" onClick={() => beginEdit(entry)}>
                            <Pencil size={17} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`历史版本 ${entry.history.length}`}
                            title={entry.history.length ? `历史版本（${entry.history.length}）` : '暂无历史版本'}
                            disabled={!entry.history.length}
                            aria-expanded={historyOpenId === entry.id}
                            onClick={() => {
                              setDeleteBase(null);
                              setHistoryOpenId(historyOpenId === entry.id ? null : entry.id);
                            }}
                          >
                            <History size={17} aria-hidden="true" />
                          </button>
                          <button type="button" className="danger" aria-label="删除" title="删除"
                            onClick={() => {
                              setHistoryOpenId(null);
                              setDeleteBase(entry);
                            }}
                          >
                            <Trash2 size={17} aria-hidden="true" />
                          </button>
                        </div>
                      )}
                      <div className={`entry-body ${agendaMode ? (agendaOpen ? 'is-agenda-open' : 'is-agenda-closed') : ''}`}>
                      <div className="entry-meta">
                        <time className="entry-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</time>
                        <ModeBadge mode={entry.mode} />
                        {entry.backfilled && (
                          <span className="backfill-badge" title="事后补记：记录时刻是所选的过去时刻">补记</span>
                        )}
                        {entry.location && entry.location !== previousLocation && (
                          <span className="entry-location location-badge">
                            <MapPin size={13} aria-hidden="true" />
                        <span className="location-badge-text">{applyTyporaSmartDashes(entry.location)}</span>
                          </span>
                        )}
                      </div>
                      {entry.items.length > 0 && (
                        <ul className="entry-items">
                          {entry.items.map((item, itemIndex) => (
                        <li key={`${item}-${itemIndex}`}><RichText text={item} query={highlightQuery} /></li>
                          ))}
                        </ul>
                      )}
                      {entry.background && (
                        <div className="entry-background">
                          {backgroundKindOf(entry.backgroundKind) === 'waiting'
                            ? <Hourglass size={15} />
                            : <Headphones size={15} />}
                          <span>
                            {BACKGROUND_KIND_LABEL[backgroundKindOf(entry.backgroundKind)]}：
                            <RichText text={entry.background} query={highlightQuery} />
                          </span>
                        </div>
                      )}
                      {entry.note && <blockquote className="entry-note"><RichText text={entry.note} query={highlightQuery} /></blockquote>}
                      {agendaMode && deleteBase?.id === entry.id && (
                        <div className="agenda-delete-confirm" role="group" aria-label="确认删除记录">
                          <span>确定删除这条记录？</span>
                          <span className="agenda-delete-confirm-actions">
                            <button type="button" className="text-button" onClick={() => setDeleteBase(null)}>
                              取消
                            </button>
                            <button
                              type="button"
                              className="danger-button small"
                              disabled={working}
                              onClick={() => void confirmDelete(deleteBase)}
                            >
                              删除
                            </button>
                          </span>
                        </div>
                      )}
                      {historyOpenId === entry.id && (
                        <div className="history-panel">
                          <div className="history-heading">
                            <strong>被保留下来的旧版本</strong>
                            <span>另一台设备同时改过，或你改过文字，都会留在这里。</span>
                          </div>
                          {[...entry.history].reverse().map((revision, revisionIndex) => (
                            <div className="history-version" key={`${revision.rev}-${revision.updatedAt}-${revisionIndex}`}>
                              <div className="history-version-head">
                                <span>第 {revision.rev} 版 · {formatDateTime(revision.updatedAt)}</span>
                                {revision.deletedAt === null && (
                                  <button type="button" className="text-button" disabled={working} onClick={() => void restoreRevision(entry, revision)}>
                                    <RotateCcw size={13} /> 恢复此版
                                  </button>
                                )}
                              </div>
                              <RevisionPreview revision={revision} />
                              <RevisionDiffView revision={revision} current={entry} />
                            </div>
                          ))}
                        </div>
                      )}
                      </div>
                    </>
                  )}
                </article>
                </li>
              </Fragment>
            );
          })}
            </ol>
          {dayEntries.length > timelineLimit && (
            <button
              type="button"
              className="soft-button timeline-more"
              onClick={() => setTimelineLimit((count) => count + TIMELINE_PAGE_SIZE)}
            >
              显示更多（还有 {dayEntries.length - timelineLimit} 条）
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
