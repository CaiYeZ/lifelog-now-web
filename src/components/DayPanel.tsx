import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react';
import {
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Feather,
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
import { formatClock, formatDateTime, formatDayTitle, relativeDayLabel, shiftDateKey } from '../domain/time';
import {
  BACKGROUND_KIND_LABEL,
  backgroundKindOf,
  MODE_HINT,
  MODE_LABEL,
  type Entry,
  type LogMode,
  type RevisionSnapshot
} from '../domain/types';
import type { LifeLogApi } from '../state/useLifeLog';
import { LegacyDocumentView } from './LegacyDocumentView';
import { RichText } from './RichText';
import type { ToastTone } from './Toast';

const TIMELINE_PAGE_SIZE = 40;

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
  showToast,
  compact = false,
  focusEntryId,
  highlightQuery = '',
  order = 'asc',
  onOrderChange,
  stackedOverview = false
}: {
  api: LifeLogApi;
  dayKey: string;
  todayKey: string;
  onDayChange: (key: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
  compact?: boolean;
  focusEntryId?: string;
  highlightQuery?: string;
  order?: 'asc' | 'desc';
  onOrderChange?: (next: 'asc' | 'desc') => void;
  /** Capture's right column: compact rows with the selected entry expanded in place. */
  stackedOverview?: boolean;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editItems, setEditItems] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editBackground, setEditBackground] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [historyOpenId, setHistoryOpenId] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [timelineLimit, setTimelineLimit] = useState(TIMELINE_PAGE_SIZE);
  const [overviewSelectedId, setOverviewSelectedId] = useState<string | null>(null);
  const previousEntryCountRef = useRef(0);

  useEffect(() => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setHistoryOpenId(null);
    setEditError(null);
    setTimelineLimit(TIMELINE_PAGE_SIZE);
    previousEntryCountRef.current = 0;
    setOverviewSelectedId(null);
  }, [dayKey]);

  const chronologicalDayEntries = useMemo(
    () => api.entries.filter((entry) => entry.deletedAt === null && entry.dayKey === dayKey),
    [api.entries, dayKey]
  );
  const dayEntries = useMemo(
    () => orderDayEntries(chronologicalDayEntries, order),
    [chronologicalDayEntries, order]
  );
  const previousLocationById = useMemo(
    () => chronologicalPreviousLocations(chronologicalDayEntries),
    [chronologicalDayEntries]
  );
  const legacyDocument = useMemo(
    () => api.legacyDocuments.find((document) => document.dayKey === dayKey),
    [api.legacyDocuments, dayKey]
  );
  const canGoNext = dayKey < todayKey;
  const visibleDayEntries = dayEntries.slice(0, timelineLimit);
  const usesFullOverview = stackedOverview && compact;
  const newestDayEntry = useMemo(() => {
    let newest: Entry | null = null;
    for (const entry of dayEntries) {
      if (
        !newest ||
        entry.observedAt > newest.observedAt ||
        (entry.observedAt === newest.observedAt && entry.createdAt > newest.createdAt)
      ) {
        newest = entry;
      }
    }
    return newest;
  }, [dayEntries]);
  const overviewSelectedEntry = stackedOverview
    ? dayEntries.find((entry) => entry.id === overviewSelectedId)
      ?? (usesFullOverview ? newestDayEntry : dayEntries[0] ?? null)
    : null;

  useEffect(() => {
    if (!stackedOverview) {
      previousEntryCountRef.current = dayEntries.length;
      return;
    }
    const previousCount = previousEntryCountRef.current;
    const grew = dayEntries.length > previousCount;
    previousEntryCountRef.current = dayEntries.length;
    if (grew && (usesFullOverview || previousCount > 0)) {
      setOverviewSelectedId(newestDayEntry?.id ?? null);
      if (!usesFullOverview && newestDayEntry) {
        const newestIndex = dayEntries.findIndex((entry) => entry.id === newestDayEntry.id);
        if (newestIndex >= timelineLimit) {
          setTimelineLimit(Math.ceil((newestIndex + 1) / TIMELINE_PAGE_SIZE) * TIMELINE_PAGE_SIZE);
        }
      }
      return;
    }
    setOverviewSelectedId((current) =>
      current && dayEntries.some((entry) => entry.id === current)
        ? current
        : (usesFullOverview ? newestDayEntry : dayEntries[0])?.id ?? null
    );
  }, [dayEntries, newestDayEntry, stackedOverview, timelineLimit, usesFullOverview]);

  const lastFocusSelectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!stackedOverview || !focusEntryId) {
      lastFocusSelectionRef.current = null;
      return;
    }
    if (lastFocusSelectionRef.current === focusEntryId) return;
    if (dayEntries.some((entry) => entry.id === focusEntryId)) {
      lastFocusSelectionRef.current = focusEntryId;
      setOverviewSelectedId(focusEntryId);
    }
  }, [dayEntries, focusEntryId, stackedOverview]);

  useEffect(() => {
    if (!focusEntryId) return;
    const targetIndex = dayEntries.findIndex((entry) => entry.id === focusEntryId);
    if (targetIndex >= timelineLimit) {
      setTimelineLimit(Math.ceil((targetIndex + 1) / TIMELINE_PAGE_SIZE) * TIMELINE_PAGE_SIZE);
    }
  }, [dayEntries, focusEntryId, timelineLimit]);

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

  const beginEdit = (entry: Entry) => {
    setEditingId(entry.id);
    setEditItems(entry.items.join('\n'));
    setEditNote(entry.note);
    setEditBackground(entry.background ?? '');
    setEditLocation(entry.location ?? '');
    setEditError(null);
    setConfirmDeleteId(null);
  };

  const saveEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingId || working) return;
    const original = dayEntries.find((entry) => entry.id === editingId);
    if (!original) return;
    const draft = cleanDraft({
      mode: original.mode,
      items: parseItems(editItems),
      note: editNote,
      background: normalizeSingleLine(editBackground) || null,
      backgroundKind: original.backgroundKind,
      location: normalizeSingleLine(editLocation, 80) || null
    });
    if (draft.items.length === 0 && !draft.note && !draft.background) {
      setEditError('内容不能全部留空。如不再需要，请删除这一条。');
      return;
    }
    setWorking(true);
    setEditError(null);
    try {
      await api.editExisting(editingId, draft);
      setEditingId(null);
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
      await api.editExisting(entry.id, {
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

  const confirmDelete = async (id: string) => {
    if (working) return;
    setWorking(true);
    try {
      await api.removeExisting(id);
      setConfirmDeleteId(null);
      showToast('这一条已删除。');
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setWorking(false);
    }
  };

  const entryPreview = (entry: Entry) => {
    const excerpt = entry.items.length > 0
      ? entry.items.join(' · ')
      : entry.note.split(/\r?\n/).find((line) => line.trim())
        ?? entry.background
        ?? '';
    return excerpt || '（空记录）';
  };

  const selectOverviewEntry = (id: string) => {
    setOverviewSelectedId(id);
    const focusSelectedCard = (attempt = 0) => window.requestAnimationFrame(() => {
      const card = document.getElementById(`entry-${id}`);
      if (card) card.focus({ preventScroll: true });
      else if (attempt < 2) focusSelectedCard(attempt + 1);
    });
    focusSelectedCard();
  };

  return (
    <section className={`day-panel ${compact ? 'day-panel-compact' : ''}`} aria-label={`${dayKey} 的记录`}>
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
            <button type="button" className="soft-button small" onClick={() => onDayChange(todayKey)}>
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

      {onOrderChange && (
        <div className="timeline-order-row">
          <span>{stackedOverview ? `落笔时间线 · ${dayEntries.length} 条` : '落笔时间线'}</span>
          <button
            type="button"
            className="timeline-order-toggle"
            onClick={() => onOrderChange(order === 'desc' ? 'asc' : 'desc')}
            aria-label={`时间线顺序：${order === 'desc' ? '最新在上' : '最早在上'}，点击切换为${order === 'desc' ? '最早在上' : '最新在上'}`}
            title="切换时间线顺序"
          >
            <ArrowUpDown size={13} />
            {order === 'desc' ? '最新在上' : '最早在上'}
          </button>
        </div>
      )}

      {legacyDocument && (
        <LegacyDocumentView
          document={legacyDocument}
          query={highlightQuery}
          onDelete={async () => {
            const removed = await api.removeLegacyDocument(legacyDocument.id);
            if (removed) showToast('历史原稿已删除。');
          }}
        />
      )}
      {legacyDocument && dayEntries.length > 0 && (
        <div className="records-divider"><span>新版记录</span></div>
      )}
      {dayEntries.length === 0 && !legacyDocument ? (
        <div className="empty-day paper-card">
          <div className="empty-day-illustration" aria-hidden="true">
            <Feather size={31} strokeWidth={1.4} />
          </div>
          <h3>这一页还空着</h3>
          <p>{dayKey === todayKey ? '日子还没有写完。回到「落笔」，记下第一件小事。' : '这一天没有留下记录。空白的日子，也可以只是被好好地过完。'}</p>
        </div>
      ) : dayEntries.length > 0 ? (
        <div className={stackedOverview ? 'timeline-overview' : undefined}>
            <ol className={`timeline ${stackedOverview ? 'timeline-stack' : ''}`}>
            {(usesFullOverview ? dayEntries : visibleDayEntries).map((entry) => {
            const isEditing = editingId === entry.id;
            const previousLocation = previousLocationById.get(entry.id) ?? null;
            if (stackedOverview && overviewSelectedEntry?.id !== entry.id) {
              const preview = entryPreview(entry);
              return (
                <li key={entry.id} className={`timeline-peek-item timeline-${entry.mode}`}>
                  <button
                    type="button"
                    className="timeline-peek"
                    title={preview}
                    onClick={() => selectOverviewEntry(entry.id)}
                  >
                    <span className="timeline-peek-when">
                      <time className="timeline-peek-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</time>
                      <ModeBadge mode={entry.mode} />
                    </span>
                    <span className="timeline-peek-preview">
                      <span className="timeline-peek-text"><RichText text={preview} query={highlightQuery} /></span>
                      {entry.items.length > 1 && (
                        <span className="timeline-peek-more">+{entry.items.length - 1}</span>
                      )}
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </li>
              );
            }
            return (
              <li key={entry.id} className={`timeline-item timeline-${entry.mode} ${stackedOverview ? 'timeline-stack-open' : ''}`}>
                <div className="timeline-rail" aria-hidden="true">
                  <span className="timeline-dot" />
                </div>
                <article
                  id={`entry-${entry.id}`}
                  className={`timeline-card ${focusEntryId === entry.id ? 'is-search-hit' : ''}`}
                  tabIndex={stackedOverview || focusEntryId === entry.id ? -1 : undefined}
                >
                  {isEditing ? (
                    <form className="edit-form" onSubmit={saveEdit}>
                      <div className="edit-form-head">
                        <div>
                          <span className="edit-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</span>
                          <ModeBadge mode={entry.mode} />
                        </div>
                        <button type="button" className="round-icon-button subtle" onClick={() => setEditingId(null)} aria-label="取消修改">
                          <X size={17} />
                        </button>
                      </div>
                      <p className="edit-note">只修改文字。原来的记录时刻与「{MODE_LABEL[entry.mode]}」含义不会改变。</p>
                      <label className="edit-label" htmlFor={`edit-items-${entry.id}`}>事项（一行一件）</label>
                      <textarea
                        id={`edit-items-${entry.id}`}
                        className="edit-items-input"
                        rows={Math.max(3, entry.items.length + 1)}
                        wrap="off"
                        value={editItems}
                        onChange={(event) => setEditItems(event.target.value)}
                      />
                      <label className="edit-label" htmlFor={`edit-background-${entry.id}`}>附记背景或等待（可选）</label>
                      <input
                        id={`edit-background-${entry.id}`}
                        type="text"
                        value={editBackground}
                        onChange={(event) => setEditBackground(event.target.value)}
                        placeholder="留空表示这条不附记背景"
                      />
                      <label className="edit-label" htmlFor={`edit-location-${entry.id}`}>地点（可选）</label>
                      <input
                        id={`edit-location-${entry.id}`}
                        type="text"
                        value={editLocation}
                        onChange={(event) => setEditLocation(event.target.value)}
                      />
                      <label className="edit-label" htmlFor={`edit-note-${entry.id}`}>感想</label>
                      <textarea
                        id={`edit-note-${entry.id}`}
                        rows={3}
                        value={editNote}
                        onChange={(event) => setEditNote(event.target.value)}
                        placeholder="可选"
                      />
                      {editError && <p className="form-error" role="alert">{editError}</p>}
                      <div className="edit-actions">
                        <button type="button" className="soft-button" onClick={() => setEditingId(null)}>取消</button>
                        <button type="submit" className="primary-button compact-button" disabled={working}>
                          <Check size={17} /> {working ? '保存中…' : '保存修改'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="entry-meta">
                        <time className="entry-time">{formatClock(entry.observedAt, entry.offsetMinutes)}</time>
                        <ModeBadge mode={entry.mode} />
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
                      <div className="entry-footer">
                        <div className="entry-actions">
                          {entry.history.length > 0 && (
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => setHistoryOpenId(historyOpenId === entry.id ? null : entry.id)}
                              aria-expanded={historyOpenId === entry.id}
                            >
                              <History size={14} /> 历史 {entry.history.length}
                            </button>
                          )}
                          <button type="button" className="text-button" onClick={() => beginEdit(entry)}>
                            <Pencil size={14} /> 改文字
                          </button>
                          {confirmDeleteId === entry.id ? (
                            <span className="delete-confirm">
                              <span>确定删除？</span>
                              <button type="button" className="danger-button small" disabled={working} onClick={() => void confirmDelete(entry.id)}>
                                删除
                              </button>
                              <button type="button" className="text-button" onClick={() => setConfirmDeleteId(null)}>取消</button>
                            </span>
                          ) : (
                            <button type="button" className="text-button danger-text" onClick={() => setConfirmDeleteId(entry.id)}>
                              <Trash2 size={14} /> 删除
                            </button>
                          )}
                        </div>
                      </div>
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
                    </>
                  )}
                </article>
              </li>
            );
          })}
            </ol>
          {!usesFullOverview && dayEntries.length > timelineLimit && (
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
