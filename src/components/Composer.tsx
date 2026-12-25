import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  Check,
  Headphones,
  MapPin,
  Plus,
  Square,
  Volume2
} from 'lucide-react';
import { cleanDraft, draftIsEmpty, parseItems } from '../domain/entries';
import { currentDayKey, dayKeyAt, formatClock, formatDayTitle } from '../domain/time';
import {
  LOG_MODES,
  MODE_HINT,
  MODE_LABEL,
  MODE_PLACEHOLDER,
  type Entry,
  type LogMode
} from '../domain/types';
import { useClock } from '../hooks/useClock';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

const LAST_LOCATION_KEY = 'lifelog.lastLocation.v1';
const COMPOSER_DRAFT_KEY = 'lifelog.composerDraft.v1';

interface StoredComposerDraft {
  mode: LogMode;
  itemsText: string;
  background: string;
  attachCurrent: boolean;
  note: string;
  location: string;
}

function readComposerDraft(): StoredComposerDraft | null {
  try {
    const raw = localStorage.getItem(COMPOSER_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredComposerDraft>;
    if (parsed.mode !== 'cutoff' && parsed.mode !== 'now' && parsed.mode !== 'start') return null;
    return {
      mode: parsed.mode,
      itemsText: typeof parsed.itemsText === 'string' ? parsed.itemsText : '',
      background: typeof parsed.background === 'string' ? parsed.background : '',
      attachCurrent: parsed.attachCurrent === true,
      note: typeof parsed.note === 'string' ? parsed.note : '',
      location: typeof parsed.location === 'string' ? parsed.location : ''
    };
  } catch {
    return null;
  }
}

/**
 * Frequent and recent matters that are short enough to be useful as one-tap chips.
 * An item used across several checkpoints scores higher; very old use fades gently.
 */
function buildQuickItems(entries: Entry[], now: number): string[] {
  const stats = new Map<string, { score: number; lastSeen: number; count: number }>();
  for (const entry of entries) {
    if (entry.deletedAt !== null) continue;
    const ageDays = Math.max(0, (now - entry.observedAt) / 86_400_000);
    const recency = Math.exp(-ageDays / 45);
    for (const item of entry.items) {
      if (item.length > 34 || item.startsWith('结束背景播放：')) continue;
      const current = stats.get(item) ?? { score: 0, lastSeen: 0, count: 0 };
      current.score += 1 + recency * 2;
      current.lastSeen = Math.max(current.lastSeen, entry.observedAt);
      current.count += 1;
      stats.set(item, current);
    }
  }
  return [...stats.entries()]
    .sort((a, b) => b[1].score - a[1].score || b[1].lastSeen - a[1].lastSeen || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 8)
    .map(([item]) => item);
}

export function Composer({
  api,
  onSaved,
  showToast
}: {
  api: LifeLogApi;
  onSaved: (dayKey: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
}) {
  const now = useClock();
  const [restoredDraft] = useState(() => readComposerDraft());
  const [mode, setMode] = useState<LogMode>(restoredDraft?.mode ?? 'cutoff');
  const [itemsText, setItemsText] = useState(restoredDraft?.itemsText ?? '');
  const [background, setBackground] = useState(restoredDraft?.background ?? '');
  const [attachCurrent, setAttachCurrent] = useState(restoredDraft?.attachCurrent ?? false);
  const [note, setNote] = useState(restoredDraft?.note ?? '');
  const [location, setLocation] = useState(
    () => restoredDraft?.location ?? localStorage.getItem(LAST_LOCATION_KEY) ?? ''
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const itemsInputRef = useRef<HTMLTextAreaElement>(null);

  const active = api.activeBackground;
  const offset = now.getTimezoneOffset();
  const logicalDay = dayKeyAt(now.getTime(), offset, api.settings.dayBoundaryHour);
  const isLateForCalendar = logicalDay !== currentDayKey(now, 0);

  // Keep unfinished typing on this device. A refresh or switching tabs must never
  // silently throw away the details the user came to record.
  useEffect(() => {
    const savedLocation = localStorage.getItem(LAST_LOCATION_KEY) ?? '';
    const hasDraft =
      Boolean(itemsText.trim()) ||
      Boolean(note.trim()) ||
      attachCurrent ||
      (mode === 'now' && Boolean(background.trim())) ||
      mode !== 'cutoff' ||
      location.trim() !== savedLocation.trim();
    if (hasDraft) {
      localStorage.setItem(
        COMPOSER_DRAFT_KEY,
        JSON.stringify({ mode, itemsText, background, attachCurrent, note, location })
      );
    } else {
      localStorage.removeItem(COMPOSER_DRAFT_KEY);
    }
  }, [attachCurrent, background, itemsText, location, mode, note]);

  // Desktop is keyboard-heavy: land in the writing area so a new observation is
  // one Ctrl+Enter away. Phones must not pop the keyboard until the user taps.
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) {
      itemsInputRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const previousActiveRef = useRef(api.activeBackground?.label ?? null);
  useEffect(() => {
    const previous = previousActiveRef.current;
    const current = api.activeBackground?.label ?? null;
    previousActiveRef.current = current;
    if (previous && !current && mode === 'now' && background.trim() === previous) {
      setBackground('');
    }
  }, [api.activeBackground?.label, background, mode]);

  const recentItems = useMemo(() => buildQuickItems(api.entries, now.getTime()), [api.entries, now]);
  const selectedQuickItems = new Set(parseItems(itemsText));

  const chooseMode = (next: LogMode) => {
    setMode(next);
    setFormError(null);
    setAttachCurrent(false);
    setBackground(next === 'now' ? api.activeBackground?.label ?? '' : '');
  };

  const toggleQuickItem = (item: string) => {
    setFormError(null);
    setItemsText((previous) => {
      const existing = parseItems(previous);
      if (existing.includes(item)) return existing.filter((value) => value !== item).join('\n');
      return [...existing, item].join('\n');
    });
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    const resolvedBackground =
      mode === 'now'
        ? background.trim() || null
        : attachCurrent && active
          ? active.label
          : null;
    const draft = cleanDraft({
      mode,
      items: parseItems(itemsText),
      note,
      background: resolvedBackground,
      location
    });
    if (draftIsEmpty(draft)) {
      setFormError('先写下一件事，或留下一句感想。记录不必完整，只要有此刻。');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const entry = await api.addEntry(draft);
      if (draft.location) localStorage.setItem(LAST_LOCATION_KEY, draft.location);
      const stamp = formatClock(entry.observedAt, entry.offsetMinutes);
      const where = api.online ? '已保存在本机' : '当前离线，已保存在本机';
      showToast(`${stamp} ${MODE_LABEL[entry.mode]} · ${where}`);
      setItemsText('');
      setNote('');
      setAttachCurrent(false);
      setBackground('');
      // After a 此刻 / 开始 observation the natural next entry is usually 截止.
      // Returning to the common mode also prevents accidentally filing later
      // completed actions under the previous mode.
      if (mode !== 'cutoff') setMode('cutoff');
      onSaved(entry.dayKey);
      window.requestAnimationFrame(() => {
        if (window.matchMedia('(pointer: fine)').matches) {
          itemsInputRef.current?.focus({ preventScroll: true });
        }
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const hotkeySubmit = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  };

  const stopBackground = async () => {
    try {
      const entry = await api.stopBackground();
      if (entry) {
        setBackground('');
        showToast('结束背景播放已记入时间线。');
        onSaved(entry.dayKey);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  return (
    <section className="composer-column" aria-label="落笔">
      <header className="view-heading capture-heading">
        <div>
          <span className="eyebrow">NOW, WRITE IT DOWN</span>
          <h1>此刻，写下来。</h1>
        </div>
        <p>不用组织过去，也不用猜开始。现在几点，就记几点。</p>
      </header>

      <div className={`composer-card paper-card mode-${mode}`}>
        <span className="paper-pin" aria-hidden="true" />
        <div className="composer-clock-row">
          <div>
            <span className="clock-kicker">记录时刻</span>
            <div className="big-clock" aria-label={`现在时间 ${formatClock(now.getTime(), offset)}`}>
              {formatClock(now.getTime(), offset)}
              <small>{String(now.getSeconds()).padStart(2, '0')}</small>
            </div>
          </div>
          <div className="day-stamp">
            <span>{formatDayTitle(logicalDay)}</span>
            {isLateForCalendar && <small>夜深了，这一笔仍记在刚才那一天</small>}
          </div>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="时间记录方式">
          {LOG_MODES.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              className={`mode-tab mode-tab-${value} ${mode === value ? 'is-active' : ''}`}
              onClick={() => chooseMode(value)}
            >
              <strong>{MODE_LABEL[value]}</strong>
              <small>{MODE_HINT[value]}</small>
            </button>
          ))}
        </div>

        <form onSubmit={submit} onKeyDown={hotkeySubmit} noValidate>
          <label className="field-label" htmlFor="items-input">
            {mode === 'cutoff' ? '已经发生的事' : mode === 'now' ? '正在做的事' : '接下来开始的事'}
            <small>一行一件，像在纸上写列表一样</small>
          </label>
          {recentItems.length > 0 && (
            <div className="quick-add-row">
              <span className="quick-add-label">常写</span>
              <div className="quick-add-chips" aria-label="常用事项，点一下加入或移出">
                {recentItems.map((item) => {
                  const selected = selectedQuickItems.has(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      className={`quick-chip ${selected ? 'is-added' : ''}`}
                      aria-pressed={selected}
                      title={selected ? '再点一次移出' : '点一下加入'}
                      onClick={() => toggleQuickItem(item)}
                    >
                      {selected ? <Check size={13} /> : <Plus size={13} />}
                      <span>{item}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <textarea
            id="items-input"
            ref={itemsInputRef}
            className="items-input"
            rows={4}
            value={itemsText}
            onChange={(event) => {
              setItemsText(event.target.value);
              if (formError) setFormError(null);
            }}
            placeholder={MODE_PLACEHOLDER[mode]}
            autoComplete="off"
            enterKeyHint="enter"
          />

          {mode === 'now' && (
            <div className="background-field">
              <div className="background-field-heading">
                <span className="background-icon"><Volume2 size={17} /></span>
                <label htmlFor="background-input">此刻的背景</label>
                <small>看剧、听歌，作为陪伴记在这里，不当作主活动计时</small>
              </div>
              <input
                id="background-input"
                type="text"
                value={background}
                onChange={(event) => setBackground(event.target.value)}
                placeholder="比如：看《一起同过窗 2》"
                maxLength={160}
                autoComplete="off"
              />
              {active && (
                <div className="active-background-inline">
                  <span>
                    <Headphones size={15} /> 正在背景播放：{active.label}
                  </span>
                  <button type="button" className="text-button" onClick={stopBackground}>
                    <Square size={12} fill="currentColor" /> 结束背景
                  </button>
                </div>
              )}
            </div>
          )}

          {mode !== 'now' && active && (
            <div className="active-background-card" title={`背景仍在播放：${active.label}`}>
              <span className="background-icon"><Headphones size={15} /></span>
              <strong>{active.label}</strong>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={attachCurrent}
                  onChange={(event) => setAttachCurrent(event.target.checked)}
                />
                <span>附记背景</span>
              </label>
              <button type="button" className="icon-text-button" onClick={stopBackground}>
                <Square size={11} fill="currentColor" /> 结束背景
              </button>
            </div>
          )}

          <div className="location-row">
            <MapPin size={16} aria-hidden="true" />
            <label htmlFor="location-input">地点</label>
            <input
              id="location-input"
              type="text"
              value={location}
              onChange={(event) => setLocation(event.target.value)}
              placeholder="可选，例如：株洲"
              maxLength={80}
              autoComplete="off"
            />
          </div>

          <label className="field-label note-label" htmlFor="note-input">
            心里的旁白 <small>可选 · 像与行动交错的那一句感想</small>
          </label>
          <div className="note-wrap">
            <span className="quote-mark" aria-hidden="true">“</span>
            <textarea
              id="note-input"
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="此刻想到的…"
            />
          </div>

          {formError && (
            <p className="form-error" role="alert">{formError}</p>
          )}

          <div className="composer-submit-row">
            <span className="submit-hint">
              <span className="hotkey-hint"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 也可记下</span>
              <span className="draft-saved-hint">草稿自动保留</span>
            </span>
            <button type="submit" className="primary-button" disabled={saving || Boolean(api.storageError)}>
              <span>{saving ? '正在落笔…' : `记下这一笔 · ${MODE_LABEL[mode]}`}</span>
              <ArrowRight size={19} />
            </button>
          </div>
        </form>
      </div>

    </section>
  );
}
