import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  ExternalLink,
  Headphones,
  Hourglass,
  Link2,
  MapPin,
  Pencil,
  Plus,
  ShoppingBasket,
  Square,
  X
} from 'lucide-react';
import {
  addCommonLink,
  COMMON_LINKS_KEY,
  parseStoredCommonLinks,
  removeCommonLink,
  updateCommonLink,
  type CommonLink
} from '../domain/commonLinks';
import { cleanDraft, draftIsEmpty, parseItems } from '../domain/entries';
import { formatMarkdownLink, normalizeLinkInput } from '../domain/inline';
import {
  addQuickItem,
  parseStoredQuickItems,
  QUICK_ITEMS_KEY,
  removeQuickItem
} from '../domain/quickItems';
import { PREFERENCES_CHANGED_EVENT, PREFERENCE_KEYS } from '../domain/preferences';
import {
  formatPurchaseLine,
  shoppingPlatformStats
} from '../domain/shopping';
import { recentLocations } from '../domain/locations';
import { currentDayKey, dayKeyAt, formatClock, formatDayTitle } from '../domain/time';
import {
  BACKGROUND_KINDS,
  containsBackgroundKind,
  LOG_MODES,
  MODE_HINT,
  MODE_LABEL,
  MODE_PLACEHOLDER,
  type BackgroundKind,
  type LogMode
} from '../domain/types';
import { useClock } from '../hooks/useClock';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

const LAST_LOCATION_KEY = 'lifelog.lastLocation.v1';
const COMPOSER_DRAFT_KEY = 'lifelog.composerDraft.v1';
const CUSTOM_PLATFORMS_KEY = 'lifelog.shoppingPlatforms.v1';
const LAST_PLATFORM_KEY = 'lifelog.lastShoppingPlatform.v1';

function readCustomPlatforms(): string[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PLATFORMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((value): value is string => typeof value === 'string').map((value) => value.trim()).filter(Boolean))].slice(0, 24)
      : [];
  } catch {
    return [];
  }
}

interface LinkHelperState {
  field: 'items' | 'note';
  label: string;
  url: string;
  start: number;
  end: number;
  error: string;
  notice: string;
}

interface StoredComposerDraft {
  mode: LogMode;
  itemsText: string;
  background: string;
  attachCurrent: boolean;
  note: string;
  location: string;
  backgroundKind: BackgroundKind;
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
      location: typeof parsed.location === 'string' ? parsed.location : '',
      backgroundKind: containsBackgroundKind(parsed.backgroundKind)
        ? parsed.backgroundKind
        : 'media'
    };
  } catch {
    return null;
  }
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
  const [backgroundKind, setBackgroundKind] = useState<BackgroundKind>(
    () => restoredDraft?.backgroundKind
      ?? api.activeBackground?.kind
      ?? (localStorage.getItem(PREFERENCE_KEYS.backgroundKind) === 'waiting' ? 'waiting' : 'media')
  );
  const [attachCurrent, setAttachCurrent] = useState(restoredDraft?.attachCurrent ?? false);
  const [note, setNote] = useState(restoredDraft?.note ?? '');
  const [location, setLocation] = useState(
    () => restoredDraft?.location ?? localStorage.getItem(LAST_LOCATION_KEY) ?? ''
  );
  const [locationOpen, setLocationOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const itemsInputRef = useRef<HTMLTextAreaElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const [linkHelper, setLinkHelper] = useState<LinkHelperState | null>(null);
  const [customPlatforms, setCustomPlatforms] = useState<string[]>(() => readCustomPlatforms());
  const [shoppingOpen, setShoppingOpen] = useState(false);
  const [shoppingProduct, setShoppingProduct] = useState('');
  const [shoppingQuantity, setShoppingQuantity] = useState('');
  const [shoppingError, setShoppingError] = useState<string | null>(null);
  const [shoppingPlatform, setShoppingPlatform] = useState(
    () => localStorage.getItem(LAST_PLATFORM_KEY) ?? '淘宝'
  );
  const [addingPlatform, setAddingPlatform] = useState(false);
  const [customPlatformText, setCustomPlatformText] = useState('');
  const [quickItems, setQuickItems] = useState<string[]>(() =>
    parseStoredQuickItems(localStorage.getItem(QUICK_ITEMS_KEY))
  );
  const [managingQuick, setManagingQuick] = useState(false);
  const [newQuickItem, setNewQuickItem] = useState('');
  const [quickError, setQuickError] = useState('');
  const [commonLinks, setCommonLinks] = useState<CommonLink[]>(() =>
    parseStoredCommonLinks(localStorage.getItem(COMMON_LINKS_KEY))
  );
  const [editingCommonLinkId, setEditingCommonLinkId] = useState<string | null>(null);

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
        JSON.stringify({ mode, itemsText, background, backgroundKind, attachCurrent, note, location })
      );
    } else {
      localStorage.removeItem(COMPOSER_DRAFT_KEY);
    }
  }, [attachCurrent, background, backgroundKind, itemsText, location, mode, note]);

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

  const platformStats = useMemo(
    () => shoppingPlatformStats(api.entries, customPlatforms),
    [api.entries, customPlatforms]
  );
  const locationSuggestions = useMemo(
    () => recentLocations(api.entries, location, 6),
    [api.entries, location]
  );
  const selectedQuickItems = new Set(parseItems(itemsText));

  useEffect(() => {
    const refreshPreferences = () => {
      setQuickItems(parseStoredQuickItems(localStorage.getItem(QUICK_ITEMS_KEY)));
      setCommonLinks(parseStoredCommonLinks(localStorage.getItem(COMMON_LINKS_KEY)));
      setCustomPlatforms(readCustomPlatforms());
      setBackgroundKind(
        localStorage.getItem(PREFERENCE_KEYS.backgroundKind) === 'waiting' ? 'waiting' : 'media'
      );
    };
    window.addEventListener(PREFERENCES_CHANGED_EVENT, refreshPreferences);
    return () => window.removeEventListener(PREFERENCES_CHANGED_EVENT, refreshPreferences);
  }, []);

  const chooseBackgroundKind = (kind: BackgroundKind) => {
    setBackgroundKind(kind);
    try {
      localStorage.setItem(PREFERENCE_KEYS.backgroundKind, kind);
    } catch {
      // The choice still applies to this open page when storage is unavailable.
    }
  };

  const chooseMode = (next: LogMode) => {
    setMode(next);
    setFormError(null);
    setAttachCurrent(false);
    setBackground(next === 'now' ? api.activeBackground?.label ?? '' : '');
    if (next === 'now') {
      setBackgroundKind(api.activeBackground?.kind ?? backgroundKind);
    }
  };

  const toggleQuickItem = (item: string) => {
    setFormError(null);
    setItemsText((previous) => {
      const existing = parseItems(previous);
      if (existing.includes(item)) return existing.filter((value) => value !== item).join('\n');
      return [...existing, item].join('\n');
    });
  };

  const saveQuickItems = (next: string[]) => {
    setQuickItems(next);
    try {
      localStorage.setItem(QUICK_ITEMS_KEY, JSON.stringify(next));
      setQuickError('');
    } catch {
      setQuickError('无法把这组常写保存在本机，请检查浏览器存储权限。');
    }
  };

  const createQuickItem = () => {
    const result = addQuickItem(quickItems, newQuickItem);
    if ('error' in result) {
      setQuickError(result.error);
      return;
    }
    saveQuickItems(result.items);
    setNewQuickItem('');
  };

  const deleteQuickItem = (item: string) => {
    saveQuickItems(removeQuickItem(quickItems, item));
  };

  const openLinkHelper = (field: 'items' | 'note') => {
    const input = field === 'items' ? itemsInputRef.current : noteInputRef.current;
    const value = field === 'items' ? itemsText : note;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    setEditingCommonLinkId(null);
    setLinkHelper({
      field,
      label: value.slice(start, end).replace(/[\r\n]+/g, ' '),
      url: '',
      start,
      end,
      error: '',
      notice: ''
    });
  };

  const closeLinkHelper = () => {
    setLinkHelper(null);
    setEditingCommonLinkId(null);
  };

  const editorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>, field: 'items' | 'note') => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openLinkHelper(field);
    }
  };

  const insertMarkupIntoHelperField = (markup: string) => {
    if (!linkHelper) return;
    const current = linkHelper.field === 'items' ? itemsText : note;
    const next = `${current.slice(0, linkHelper.start)}${markup}${current.slice(linkHelper.end)}`;
    if (linkHelper.field === 'items') setItemsText(next);
    else setNote(next);
    const caret = linkHelper.start + markup.length;
    closeLinkHelper();
    if (formError) setFormError(null);
    window.requestAnimationFrame(() => {
      const input = linkHelper.field === 'items' ? itemsInputRef.current : noteInputRef.current;
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(caret, caret);
    });
  };

  const insertLink = () => {
    if (!linkHelper) return;
    const normalized = normalizeLinkInput(linkHelper.url);
    if ('error' in normalized) {
      setLinkHelper({ ...linkHelper, error: normalized.error, notice: '' });
      return;
    }
    const label = linkHelper.label.trim() || normalized.value;
    insertMarkupIntoHelperField(formatMarkdownLink(label, normalized.value));
  };

  const saveCurrentLinkAsCommon = () => {
    if (!linkHelper) return;
    const editing = editingCommonLinkId !== null;
    const result = editing
      ? updateCommonLink(commonLinks, editingCommonLinkId, {
          label: linkHelper.label,
          url: linkHelper.url
        })
      : addCommonLink(commonLinks, {
          label: linkHelper.label,
          url: linkHelper.url
        });
    if ('error' in result) {
      setLinkHelper({ ...linkHelper, error: result.error, notice: '' });
      return;
    }
    try {
      localStorage.setItem(COMMON_LINKS_KEY, JSON.stringify(result.links));
    } catch {
      setLinkHelper({ ...linkHelper, error: '无法把常用链接保存在本机，请检查浏览器存储权限。', notice: '' });
      return;
    }
    setCommonLinks(result.links);
    if (editing) setEditingCommonLinkId(null);
    setLinkHelper({
      ...linkHelper,
      label: result.link.label,
      url: result.link.url,
      error: '',
      notice: editing
        ? `已更新常用链接「${result.link.label}」`
        : `已把「${result.link.label}」存为常用链接`
    });
  };

  const insertCommonLink = (link: CommonLink) => {
    if (!linkHelper) return;
    insertMarkupIntoHelperField(formatMarkdownLink(link.label, link.url));
  };

  const deleteCommonLink = (id: string) => {
    const next = removeCommonLink(commonLinks, id);
    try {
      localStorage.setItem(COMMON_LINKS_KEY, JSON.stringify(next));
      setCommonLinks(next);
      if (editingCommonLinkId === id) {
        setEditingCommonLinkId(null);
        setLinkHelper(linkHelper
          ? { ...linkHelper, label: '', url: '', error: '', notice: '已删除正在修改的常用链接' }
          : null);
      } else if (linkHelper) {
        setLinkHelper({ ...linkHelper, error: '', notice: '已删除一个常用链接' });
      }
    } catch {
      if (linkHelper) setLinkHelper({ ...linkHelper, error: '无法更新本机常用链接', notice: '' });
    }
  };

  const beginEditCommonLink = (link: CommonLink) => {
    if (!linkHelper) return;
    setEditingCommonLinkId(link.id);
    setLinkHelper({
      ...linkHelper,
      label: link.label,
      url: link.url,
      error: '',
      notice: `正在修改「${link.label}」，改好后点“保存修改”`
    });
  };

  const chooseShoppingPlatform = (name: string) => {
    setShoppingPlatform(name);
    setShoppingError(null);
    localStorage.setItem(LAST_PLATFORM_KEY, name);
  };

  const addCustomPlatform = () => {
    const name = customPlatformText.replace(/[\s[\]{}()<>]/g, '').slice(0, 20);
    if (!name) {
      setShoppingError('平台名称不能为空。');
      return;
    }
    const next = [...new Set([...customPlatforms, name])];
    setCustomPlatforms(next);
    localStorage.setItem(CUSTOM_PLATFORMS_KEY, JSON.stringify(next));
    chooseShoppingPlatform(name);
    setCustomPlatformText('');
    setAddingPlatform(false);
  };

  const addPurchaseToComposer = () => {
    const result = formatPurchaseLine({
      platform: shoppingPlatform,
      product: shoppingProduct,
      quantity: shoppingQuantity
    });
    if ('error' in result) {
      setShoppingError(result.error);
      return;
    }
    setItemsText((previous) => `${previous.trimEnd()}${previous.trim() ? '\n' : ''}${result.line}`);
    setShoppingProduct('');
    setShoppingQuantity('');
    setShoppingError(null);
    setShoppingOpen(false);
    setFormError(null);
    window.requestAnimationFrame(() => itemsInputRef.current?.focus({ preventScroll: true }));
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
    const resolvedBackgroundKind: BackgroundKind | undefined = resolvedBackground
      ? mode === 'now'
        ? backgroundKind
        : active?.kind ?? 'media'
      : undefined;
    const draft = cleanDraft({
      mode,
      items: parseItems(itemsText),
      note,
      background: resolvedBackground,
      backgroundKind: resolvedBackgroundKind,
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
    const wasWaiting = active?.kind === 'waiting';
    try {
      const entry = await api.stopBackground();
      if (entry) {
        setBackground('');
        showToast(wasWaiting ? '结束等待已记入时间线。' : '结束背景播放已记入时间线。');
        onSaved(entry.dayKey);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const renderLinkHelper = (field: 'items' | 'note') => {
    if (!linkHelper || linkHelper.field !== field) return null;
    return (
      <div className="link-helper" role="group" aria-label="插入 Markdown 链接">
        <div className="link-helper-title"><Link2 size={14} /> 插入链接 <span>存下来的仍是 `[文字](地址)` 原文</span></div>
        {commonLinks.length > 0 && (
          <div className="common-links-block">
            <div className="common-links-head">
              <span>常用链接</span>
              <small>点名称插入，点箭头直接打开</small>
            </div>
            <div className="common-links-list">
              {commonLinks.map((link) => (
                <span
                  className={`common-link-item ${editingCommonLinkId === link.id ? 'is-editing' : ''}`}
                  key={link.id}
                >
                  <button
                    type="button"
                    className="common-link-insert"
                    onClick={() => insertCommonLink(link)}
                    title={`插入 ${formatMarkdownLink(link.label, link.url)}`}
                  >
                    {link.label}
                  </button>
                  <button
                    type="button"
                    className="common-link-edit"
                    onClick={() => beginEditCommonLink(link)}
                    aria-label={`修改常用链接：${link.label}`}
                    title="修改名称或地址"
                  >
                    <Pencil size={11} />
                  </button>
                  <a
                    href={link.url}
                    target={link.url.toLowerCase().startsWith('mailto:') ? undefined : '_blank'}
                    rel={link.url.toLowerCase().startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                    aria-label={`打开常用链接：${link.label}`}
                    title="直接打开链接"
                  >
                    <ExternalLink size={12} />
                  </a>
                  <button
                    type="button"
                    className="common-link-remove"
                    onClick={() => deleteCommonLink(link.id)}
                    aria-label={`删除常用链接：${link.label}`}
                    title="删除这个常用链接"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="link-helper-fields">
          <label>
            <span>显示文字</span>
            <input
              type="text"
              value={linkHelper.label}
              onChange={(event) => setLinkHelper({ ...linkHelper, label: event.target.value, error: '', notice: '' })}
              placeholder="比如：商品页面"
              autoComplete="off"
              autoFocus={!linkHelper.label}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  insertLink();
                } else if (event.key === 'Escape') closeLinkHelper();
              }}
            />
          </label>
          <label className="link-helper-url">
            <span>链接地址</span>
            <input
              type="url"
              value={linkHelper.url}
              onChange={(event) => setLinkHelper({ ...linkHelper, url: event.target.value, error: '', notice: '' })}
              placeholder="https://…"
              autoComplete="off"
              spellCheck={false}
              autoFocus={Boolean(linkHelper.label)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  insertLink();
                } else if (event.key === 'Escape') closeLinkHelper();
              }}
            />
          </label>
          <div className="link-helper-actions">
            <button type="button" className="primary-button compact-button" onClick={insertLink}>
              插入链接
            </button>
            <button type="button" className="text-button common-link-save" onClick={saveCurrentLinkAsCommon}>
              {editingCommonLinkId ? <Check size={13} /> : <BookmarkPlus size={13} />}
              {editingCommonLinkId ? '保存修改' : '存为常用'}
            </button>
            <button type="button" className="text-button" onClick={closeLinkHelper}>
              取消
            </button>
          </div>
        </div>
        {linkHelper.error && <p className="link-helper-error" role="alert">{linkHelper.error}</p>}
        {linkHelper.notice && <p className="link-helper-notice" role="status">{linkHelper.notice}</p>}
      </div>
    );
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
          <div className="field-label">
            <label htmlFor="items-input">
              {mode === 'cutoff' ? '已经发生的事' : mode === 'now' ? '正在做的事' : '接下来开始的事'}
            </label>
            <span className="field-label-tools">
              <small>一行一件，像在纸上写列表一样</small>
              <button
                type="button"
                className={`shopping-toggle ${shoppingOpen ? 'is-open' : ''}`}
                aria-expanded={shoppingOpen}
                onClick={() => {
                  setShoppingOpen(!shoppingOpen);
                  setShoppingError(null);
                }}
              >
                <ShoppingBasket size={14} /> 买一笔
              </button>
              <button type="button" className="inline-tool-button" onClick={() => openLinkHelper('items')}>
                <Link2 size={13} /> 链接
              </button>
            </span>
          </div>
          <div className="quick-add-row">
            <span className="quick-add-label">常写</span>
            <div className="quick-add-chips" aria-label="我创建的常写事项，点一下加入或移出">
              {quickItems.map((item) => {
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
              <button
                type="button"
                className="quick-chip quick-chip-manage"
                aria-expanded={managingQuick}
                onClick={() => {
                  setManagingQuick(!managingQuick);
                  setQuickError('');
                }}
              >
                {managingQuick ? <X size={13} /> : <Plus size={13} />}
                <span>{managingQuick ? '收起常写' : quickItems.length ? '管理常写' : '新建常写'}</span>
              </button>
            </div>
          </div>
          {managingQuick && (
            <div className="quick-manage-panel" role="group" aria-label="管理我创建的常写事项">
              <div className="quick-manage-head">
                <div>
                  <strong>我的常写</strong>
                  <span>只保留你亲手添加的事项，不会从日志自动生成。</span>
                </div>
                <button type="button" className="icon-button-quiet" onClick={() => setManagingQuick(false)} aria-label="收起常写管理">
                  <X size={15} />
                </button>
              </div>
              {quickItems.length > 0 && (
                <div className="quick-manage-list" aria-label="已创建的常写事项">
                  {quickItems.map((item) => (
                    <span className="quick-managed-item" key={item}>
                      <span>{item}</span>
                      <button
                        type="button"
                        onClick={() => deleteQuickItem(item)}
                        aria-label={`删除常写：${item}`}
                        title="删除这个常写"
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="quick-manage-add">
                <label className="sr-only" htmlFor="quick-item-input">新的常写事项</label>
                <input
                  id="quick-item-input"
                  type="text"
                  value={newQuickItem}
                  maxLength={40}
                  placeholder="自己写一个，比如：吃午饭"
                  autoComplete="off"
                  onChange={(event) => {
                    setNewQuickItem(event.target.value);
                    if (quickError) setQuickError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      createQuickItem();
                    } else if (event.key === 'Escape') {
                      setManagingQuick(false);
                    }
                  }}
                />
                <button type="button" className="soft-button small" onClick={createQuickItem}>
                  <Plus size={13} /> 添加
                </button>
              </div>
              {quickError && <p className="quick-manage-error" role="alert">{quickError}</p>}
            </div>
          )}
          {shoppingOpen && (
            <div className="shopping-helper" role="group" aria-label="购物平台快捷输入">
              <div className="shopping-helper-head">
                <strong>买一笔</strong>
                <span>加入输入框后仍是普通文字，不会新增重复数据。</span>
                <button type="button" className="icon-button-quiet" onClick={() => setShoppingOpen(false)} aria-label="收起购物助手">
                  <X size={15} />
                </button>
              </div>
              <div className="shopping-platforms" aria-label="选择购物平台">
                {platformStats.map((platform) => (
                  <button
                    key={platform.name}
                    type="button"
                    className={`shopping-platform ${shoppingPlatform === platform.name ? 'is-selected' : ''}`}
                    aria-pressed={shoppingPlatform === platform.name}
                    onClick={() => chooseShoppingPlatform(platform.name)}
                    title={platform.count ? `以前用过 ${platform.count} 次` : '点一下选择'}
                  >
                    {platform.name}
                  </button>
                ))}
                <button type="button" className="shopping-platform add-platform" onClick={() => setAddingPlatform(!addingPlatform)}>
                  <Plus size={12} /> 自定义
                </button>
              </div>
              {addingPlatform && (
                <div className="add-platform-row">
                  <label htmlFor="custom-platform-input" className="sr-only">新平台名称</label>
                  <input
                    id="custom-platform-input"
                    type="text"
                    value={customPlatformText}
                    maxLength={20}
                    onChange={(event) => setCustomPlatformText(event.target.value)}
                    placeholder="平台名称，如 天猫"
                    autoComplete="off"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addCustomPlatform();
                      }
                    }}
                  />
                  <button type="button" className="soft-button small" onClick={addCustomPlatform}>添加并选择</button>
                </div>
              )}
              <div className="shopping-helper-fields">
                <label>
                  <span>买了什么</span>
                  <input
                    id="shopping-product-input"
                    type="text"
                    value={shoppingProduct}
                    onChange={(event) => {
                      setShoppingProduct(event.target.value);
                      setShoppingError(null);
                    }}
                    placeholder="如：洗衣液"
                    autoComplete="off"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addPurchaseToComposer();
                      }
                    }}
                  />
                </label>
                <label className="shopping-quantity-field">
                  <span>数量（可空）</span>
                  <input
                    id="shopping-quantity-input"
                    type="text"
                    value={shoppingQuantity}
                    onChange={(event) => setShoppingQuantity(event.target.value)}
                    placeholder="2 / 500g"
                    autoComplete="off"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addPurchaseToComposer();
                      }
                    }}
                  />
                </label>
                <button type="button" className="primary-button compact-button" onClick={addPurchaseToComposer}>
                  加入输入
                </button>
              </div>
              {shoppingError && <p className="link-helper-error" role="alert">{shoppingError}</p>}
              <p className="shopping-preview">将写入：<code>{`[${shoppingPlatform}] 买@${shoppingProduct.trim() || '商品'}${shoppingQuantity.trim() ? `…` : ''}`}</code></p>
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
            onKeyDown={(event) => editorKeyDown(event, 'items')}
          />
          {renderLinkHelper('items')}

          {mode === 'now' && (
            <div className="background-field">
              <div className="background-kind-tabs" role="group" aria-label="同时在等的类型">
                {BACKGROUND_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`background-kind-tab ${backgroundKind === kind ? 'is-selected' : ''}`}
                    aria-pressed={backgroundKind === kind}
                    onClick={() => chooseBackgroundKind(kind)}
                  >
                    {kind === 'waiting' ? <Hourglass size={13} /> : <Headphones size={13} />}
                    {kind === 'waiting' ? '正在等待' : '背景播放'}
                  </button>
                ))}
              </div>
              <div className="background-field-heading">
                <span className="background-icon">
                  {backgroundKind === 'waiting' ? <Hourglass size={17} /> : <Headphones size={17} />}
                </span>
                <label htmlFor="background-input">
                  {backgroundKind === 'waiting' ? '此刻正在等待什么' : '此刻的背景'}
                </label>
                <small>
                  {backgroundKind === 'waiting'
                    ? '等人、等回复、等生成或等外卖，记在这里，不当作主活动计时'
                    : '看剧、听歌，作为陪伴记在这里，不当作主活动计时'}
                </small>
              </div>
              <input
                id="background-input"
                type="text"
                value={background}
                onChange={(event) => setBackground(event.target.value)}
                placeholder={backgroundKind === 'waiting' ? '比如：AI 生成完成、等外卖' : '比如：看《一起同过窗 2》'}
                maxLength={160}
                autoComplete="off"
              />
              {active && (
                <div className="active-background-inline">
                  <span>
                    {active.kind === 'waiting' ? <Hourglass size={15} /> : <Headphones size={15} />}{' '}
                    {active.kind === 'waiting' ? '正在等待' : '正在背景播放'}：{active.label}
                  </span>
                  <button type="button" className="text-button" onClick={stopBackground}>
                    <Square size={12} fill="currentColor" />{' '}
                    {active.kind === 'waiting' ? '结束等待' : '结束背景'}
                  </button>
                </div>
              )}
            </div>
          )}

          {mode !== 'now' && active && (
            <div
              className="active-background-card"
              title={`${active.kind === 'waiting' ? '正在等待' : '背景仍在播放'}：${active.label}`}
            >
              <span className="background-icon">
                {active.kind === 'waiting' ? <Hourglass size={15} /> : <Headphones size={15} />}
              </span>
              <strong>{active.label}</strong>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={attachCurrent}
                  onChange={(event) => setAttachCurrent(event.target.checked)}
                />
                <span>{active.kind === 'waiting' ? '附记等待' : '附记背景'}</span>
              </label>
              <button type="button" className="icon-text-button" onClick={stopBackground}>
                <Square size={11} fill="currentColor" />{' '}
                {active.kind === 'waiting' ? '结束等待' : '结束背景'}
              </button>
            </div>
          )}

          <div className="location-field-wrap">
            <div className="location-row">
              <MapPin size={16} aria-hidden="true" />
              <label htmlFor="location-input">地点</label>
              <input
                id="location-input"
                type="text"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                onFocus={() => setLocationOpen(true)}
                onBlur={() => window.setTimeout(() => setLocationOpen(false), 120)}
                placeholder="可选，例如：株洲"
                maxLength={80}
                autoComplete="off"
                aria-autocomplete="list"
                aria-controls="recent-location-suggestions"
              />
            </div>
            {locationOpen && locationSuggestions.length > 0 && (
              <div
                id="recent-location-suggestions"
                className="location-suggestions"
                role="group"
                aria-label="最近使用的地点"
              >
                <span>最近</span>
                {locationSuggestions.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setLocation(name);
                      setLocationOpen(false);
                    }}
                  >
                    <MapPin size={11} aria-hidden="true" /> {name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="field-label note-label">
            <label htmlFor="note-input">心里的旁白</label>
            <span className="field-label-tools">
              <small>可选 · 像与行动交错的那一句感想</small>
              <button type="button" className="inline-tool-button" onClick={() => openLinkHelper('note')}>
                <Link2 size={13} /> 链接
              </button>
            </span>
          </div>
          <div className="note-wrap">
            <span className="quote-mark" aria-hidden="true">“</span>
            <textarea
              id="note-input"
              ref={noteInputRef}
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="此刻想到的…"
              onKeyDown={(event) => editorKeyDown(event, 'note')}
            />
          </div>
          {renderLinkHelper('note')}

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
