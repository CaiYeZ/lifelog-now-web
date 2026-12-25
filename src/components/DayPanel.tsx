import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Feather,
  Headphones,
  History,
  MapPin,
  Pencil,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import { cleanDraft, normalizeSingleLine, parseItems } from '../domain/entries';
import { formatClock, formatDateTime, formatDayTitle, relativeDayLabel, shiftDateKey } from '../domain/time';
import { MODE_HINT, MODE_LABEL, type Entry, type LogMode, type RevisionSnapshot } from '../domain/types';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

function ModeBadge({ mode }: { mode: LogMode }) {
  return (
    <span className={`mode-badge mode-badge-${mode}`} title={MODE_HINT[mode]}>
      {MODE_LABEL[mode]}
    </span>
  );
}

function displayItems(entry: Pick<Entry, 'items' | 'background'>): string[] {
  const facts = [...entry.items];
  if (entry.background) facts.push(`背景播放：${entry.background}`);
  return facts;
}

function RevisionPreview({ revision }: { revision: RevisionSnapshot }) {
  return (
    <div className="history-version-body">
      {revision.items.length > 0 && (
        <ul>
          {revision.items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
        </ul>
      )}
      {revision.background && <p className="history-background">背景播放：{revision.background}</p>}
      {revision.note && <blockquote>{revision.note}</blockquote>}
      {revision.deletedAt !== null && <p className="history-deleted">这一版曾删除该记录</p>}
    </div>
  );
}

export function DayPanel({
  api,
  dayKey,
  todayKey,
  onDayChange,
  showToast,
  compact = false
}: {
  api: LifeLogApi;
  dayKey: string;
  todayKey: string;
  onDayChange: (key: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
  compact?: boolean;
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

  useEffect(() => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setHistoryOpenId(null);
    setEditError(null);
  }, [dayKey]);

  const dayEntries = useMemo(
    () => api.entries.filter((entry) => entry.deletedAt === null && entry.dayKey === dayKey),
    [api.entries, dayKey]
  );
  const canGoNext = dayKey < todayKey;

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

      {dayEntries.length === 0 ? (
        <div className="empty-day paper-card">
          <div className="empty-day-illustration" aria-hidden="true">
            <Feather size={31} strokeWidth={1.4} />
          </div>
          <h3>这一页还空着</h3>
          <p>{dayKey === todayKey ? '日子还没有写完。回到「落笔」，记下第一件小事。' : '这一天没有留下记录。空白的日子，也可以只是被好好地过完。'}</p>
        </div>
      ) : (
        <ol className="timeline">
          {dayEntries.map((entry, index) => {
            const isEditing = editingId === entry.id;
            const previousLocation = index > 0 ? dayEntries[index - 1].location : null;
            return (
              <li key={entry.id} className={`timeline-item timeline-${entry.mode}`}>
                <div className="timeline-rail" aria-hidden="true">
                  <span className="timeline-dot" />
                </div>
                <article className="timeline-card">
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
                        rows={Math.max(3, entry.items.length + 1)}
                        value={editItems}
                        onChange={(event) => setEditItems(event.target.value)}
                      />
                      <label className="edit-label" htmlFor={`edit-background-${entry.id}`}>附记背景（可选）</label>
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
                          <span className="entry-location"><MapPin size={13} /> {entry.location}</span>
                        )}
                      </div>
                      {entry.items.length > 0 && (
                        <ul className="entry-items">
                          {entry.items.map((item, itemIndex) => (
                            <li key={`${item}-${itemIndex}`}>{item}</li>
                          ))}
                        </ul>
                      )}
                      {entry.background && (
                        <div className="entry-background">
                          <Headphones size={15} />
                          <span>背景播放：{entry.background}</span>
                        </div>
                      )}
                      {entry.note && <blockquote className="entry-note">{entry.note}</blockquote>}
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
      )}
    </section>
  );
}
