import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent
} from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  CalendarDays,
  Check,
  ExternalLink,
  Headphones,
  History,
  Hourglass,
  Link2,
  MapPin,
  Pencil,
  Plus,
  ShoppingBasket,
  Square,
  Trash2,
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
import {
  backfillDefaults,
  isBackfillDateKey,
  isBackfillTimeText,
  resolveBackfill
} from '../domain/backfill';
import { formatMarkdownLink, normalizeLinkInput } from '../domain/inline';
import {
  addQuickItem,
  parseStoredQuickItems,
  QUICK_ITEMS_KEY
} from '../domain/quickItems';
import {
  notifyPreferencesEdited,
  PREFERENCES_CHANGED_EVENT,
  PREFERENCE_KEYS
} from '../domain/preferences';
import {
  formatPurchaseLine,
  shoppingPlatformStats
} from '../domain/shopping';
import { recentLocations } from '../domain/locations';
import { applyTyporaSmartDashes } from '../domain/typography';
import {
  AUTO_PAIR_OPEN,
  autoPairAfterChange,
  autoPairOnKeyDown,
  insertLineAtSelection
} from '../domain/editing';
import {
  currentDayKey,
  dayKeyAt,
  formatClock,
  formatDayTitle,
  localDateKey,
  relativeDayLabel,
  shiftDateKey
} from '../domain/time';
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
import { storeComposerVersion, useComposerSlot } from '../hooks/useComposerSlot';
import { useClock } from '../hooks/useClock';
import type { DraftPreviewData } from './DraftPreview';
import { EntryInsertError, type LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

const LAST_LOCATION_KEY = 'lifelog.lastLocation.v1';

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
  backfill: boolean;
  backfillDate: string;
  backfillTime: string;
}

function readComposerDraft(draftKey: string): (StoredComposerDraft & { raw: string }) | null {
  try {
    const raw = localStorage.getItem(draftKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredComposerDraft>;
    if (parsed.mode !== 'cutoff' && parsed.mode !== 'now' && parsed.mode !== 'start') return null;
    return {
      raw,
      mode: parsed.mode,
      itemsText: typeof parsed.itemsText === 'string' ? parsed.itemsText : '',
      background: typeof parsed.background === 'string' ? parsed.background : '',
      attachCurrent: parsed.attachCurrent === true,
      note: typeof parsed.note === 'string' ? parsed.note : '',
      location: typeof parsed.location === 'string' ? parsed.location : '',
      backgroundKind: containsBackgroundKind(parsed.backgroundKind)
        ? parsed.backgroundKind
        : 'media',
      backfill: parsed.backfill === true,
      backfillDate: isBackfillDateKey(parsed.backfillDate) ? parsed.backfillDate : '',
      backfillTime: isBackfillTimeText(parsed.backfillTime) ? parsed.backfillTime : ''
    };
  } catch {
    return null;
  }
}

interface ComposerProps {
  api: LifeLogApi;
  onSaved: (dayKey: string) => void;
  showToast: (message: string, tone?: ToastTone) => void;
  onDraftPreviewChange?: (preview: DraftPreviewData) => void;
}

export function Composer(props: ComposerProps) {
  const { key, current, resume, keepOther } = useComposerSlot();
  return key ? <ComposerForm key={key} {...props} slot={current} resume={resume} keepOther={keepOther} /> : null;
}

function ComposerForm({
  api, onSaved, showToast, onDraftPreviewChange, slot, resume, keepOther
}: ComposerProps & { slot: { current: string }; resume?: () => void; keepOther: (raw: string) => void }) {
  const now = useClock();
  const [restoredDraft] = useState(() => readComposerDraft(slot.current));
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
  const [backfillOn, setBackfillOn] = useState(restoredDraft?.backfill === true);
  const [backfillDate, setBackfillDate] = useState(
    () => restoredDraft?.backfillDate || backfillDefaults(now).date
  );
  const [backfillTime, setBackfillTime] = useState(
    () => restoredDraft?.backfillTime || backfillDefaults(now).time
  );
  const backfillDateRef = useRef<HTMLInputElement>(null);
  const [locationOpen, setLocationOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const draftVersion = useRef(0);
  const lastStoredDraft = useRef<string | null>(null);
  const [draftWriteFailed, setDraftWriteFailed] = useState(false);
  useLayoutEffect(() => {
    draftVersion.current++;
  }, [
    attachCurrent,
    backfillDate,
    backfillOn,
    backfillTime,
    background,
    backgroundKind,
    itemsText,
    location,
    mode,
    note
  ]);
  const itemsInputRef = useRef<HTMLTextAreaElement>(null);
  const locationInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const [linkHelper, setLinkHelper] = useState<LinkHelperState | null>(null);
  const [customPlatforms, setCustomPlatforms] = useState<string[]>(() => readCustomPlatforms());
  const [shoppingOpen, setShoppingOpen] = useState(false);
  const [shoppingProduct, setShoppingProduct] = useState('');
  const [shoppingQuantity, setShoppingQuantity] = useState('');
  const [shoppingAmount, setShoppingAmount] = useState('');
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
  const [quickDeleteMode, setQuickDeleteMode] = useState(false);
  const [quickDeleteSelection, setQuickDeleteSelection] = useState<Set<string>>(() => new Set());
  const [quickDeleteConfirm, setQuickDeleteConfirm] = useState(false);
  const [newQuickItem, setNewQuickItem] = useState('');
  const [quickError, setQuickError] = useState('');
  const [commonLinks, setCommonLinks] = useState<CommonLink[]>(() =>
    parseStoredCommonLinks(localStorage.getItem(COMMON_LINKS_KEY))
  );
  const [editingCommonLinkId, setEditingCommonLinkId] = useState<string | null>(null);
  const quickPanelRef = useRef<HTMLDivElement>(null);
  const quickPaletteRef = useRef<HTMLDivElement>(null);
  const quickToggleRef = useRef<HTMLButtonElement>(null);

  const active = api.activeBackground;
  const offset = now.getTimezoneOffset();
  const logicalDay = dayKeyAt(now.getTime(), offset, api.settings.dayBoundaryHour);
  const isLateForCalendar = logicalDay !== currentDayKey(now, 0);
  const composingRef = useRef(false);
  const calendarToday = localDateKey(now.getTime(), offset);
  const backfill = useMemo(
    () => backfillOn
      ? resolveBackfill({
          date: backfillDate,
          time: backfillTime,
          boundaryHour: api.settings.dayBoundaryHour,
          now
        })
      : null,
    [api.settings.dayBoundaryHour, backfillDate, backfillOn, backfillTime, now]
  );
  const backfillMoment = backfill?.ok ? backfill.moment : null;
  const backfillStatus = backfill
    ? backfill.ok
      ? `将记到：${relativeDayLabel(backfill.moment.dayKey, logicalDay)} ${formatClock(backfill.moment.observedAt, backfill.moment.offsetMinutes)}`
      : backfill.error
    : '';

  useEffect(() => {
    if (!onDraftPreviewChange) return;
    const resolvedBackground = mode === 'now'
      ? background.trim() || null
      : !backfillOn && attachCurrent && active
        ? active.label
        : null;
    const draft = cleanDraft({
      mode,
      items: parseItems(itemsText),
      note,
      background: resolvedBackground,
      backgroundKind: resolvedBackground
        ? mode === 'now'
          ? backgroundKind
          : active?.kind ?? 'media'
        : undefined,
      location
    });
    onDraftPreviewChange({
      draft,
      observedAt: backfillMoment?.observedAt ?? now.getTime(),
      offsetMinutes: backfillMoment?.offsetMinutes ?? offset,
      dayKey: backfillMoment?.dayKey ?? logicalDay,
      backfilled: Boolean(backfillMoment)
    });
  }, [
    attachCurrent,
    active,
    backfillMoment,
    backfillOn,
    background,
    backgroundKind,
    itemsText,
    location,
    logicalDay,
    mode,
    note,
    now,
    offset,
    onDraftPreviewChange
  ]);

  type AutoPairField = 'items' | 'note' | 'background' | 'location';
  const autoPairFieldValue = (field: AutoPairField) => {
    if (field === 'items') return itemsText;
    if (field === 'note') return note;
    if (field === 'background') return background;
    return location;
  };
  const setAutoPairFieldValue = (field: AutoPairField, value: string) => {
    if (field === 'items') {
      setItemsText(value);
      if (formError) setFormError(null);
    } else if (field === 'note') setNote(value);
    else if (field === 'background') setBackground(value);
    else setLocation(value);
  };
  const restoreInputSelection = (
    input: HTMLInputElement | HTMLTextAreaElement,
    start: number,
    end: number
  ) => {
    window.requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
    });
  };
  const handleAutoPairKeyDown = (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    field: AutoPairField
  ): boolean => {
    if (event.nativeEvent.isComposing) return false;
    const value = autoPairFieldValue(field);
    const input = event.currentTarget;
    const result = autoPairOnKeyDown(
      value,
      input.selectionStart ?? value.length,
      input.selectionEnd ?? value.length,
      event.key
    );
    if (!result) return false;
    event.preventDefault();
    if (result.value !== value) setAutoPairFieldValue(field, result.value);
    restoreInputSelection(input, result.start, result.end);
    return true;
  };
  const handleAutoPairChange = (
    field: AutoPairField,
    event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const previous = autoPairFieldValue(field);
    const next = event.currentTarget.value;
    const paired = composingRef.current
      ? null
      : autoPairAfterChange(previous, next, event.currentTarget.selectionStart ?? next.length);
    setAutoPairFieldValue(field, paired ? paired.value : next);
    if (paired) restoreInputSelection(event.currentTarget, paired.start, paired.end);
  };
  const finishCompositionPair = (
    field: AutoPairField,
    input: HTMLInputElement | HTMLTextAreaElement,
    committed: string
  ) => {
    composingRef.current = false;
    if (committed.length !== 1) return;
    const close = AUTO_PAIR_OPEN[committed];
    if (!close) return;
    window.setTimeout(() => {
      if (!input.isConnected) return;
      const value = input.value;
      const caret = input.selectionStart ?? value.length;
      if (caret < 1 || value[caret - 1] !== committed || value[caret] === close) return;
      if (
        (committed === '"' || committed === "'") &&
        /[A-Za-z0-9_]/.test(value[caret - 2] ?? '')
      ) return;
      setAutoPairFieldValue(field, `${value.slice(0, caret)}${close}${value.slice(caret)}`);
      restoreInputSelection(input, caret, caret);
    }, 0);
  };

  const resetQuickDelete = () => {
    setQuickDeleteMode(false);
    setQuickDeleteSelection(new Set());
    setQuickDeleteConfirm(false);
  };

  const focusFirstQuickOption = () => {
    window.requestAnimationFrame(() => {
      quickPaletteRef.current
        ?.querySelector<HTMLElement>('.quick-chip, #quick-item-input')
        ?.focus({ preventScroll: true });
    });
  };

  const exitQuickDeleteMode = () => {
    resetQuickDelete();
    focusFirstQuickOption();
  };

  const closeQuickPalette = (restoreFocus = false) => {
    setManagingQuick(false);
    setQuickError('');
    resetQuickDelete();
    if (restoreFocus) {
      window.requestAnimationFrame(() => quickToggleRef.current?.focus({ preventScroll: true }));
    }
  };

  // Keep unfinished typing on this device. A refresh or switching tabs must never
  // silently throw away the details the user came to record.
  useEffect(() => {
    if (!navigator.locks && restoredDraft && draftVersion.current === 1) {
      lastStoredDraft.current = restoredDraft.raw;
      return;
    }
    const savedLocation = localStorage.getItem(LAST_LOCATION_KEY) ?? '';
    const hasDraft =
      Boolean(itemsText.trim()) ||
      Boolean(note.trim()) ||
      backfillOn ||
      attachCurrent ||
      (mode === 'now' && Boolean(background.trim())) ||
      mode !== 'cutoff' ||
      location.trim() !== savedLocation.trim();
    try {
      if (hasDraft) {
        const serialized = JSON.stringify({
          mode,
          itemsText,
          background,
          backgroundKind,
          attachCurrent,
          note,
          location,
          backfill: backfillOn,
          backfillDate,
          backfillTime
        });
        storeComposerVersion(slot, serialized);
        lastStoredDraft.current = serialized;
      } else if (lastStoredDraft.current === localStorage.getItem(slot.current)) {
        // A different tab may have begun another draft while this save waited.
        localStorage.removeItem(slot.current);
        lastStoredDraft.current = null;
      }
      setDraftWriteFailed(false);
    } catch {
      setDraftWriteFailed(true);
    }
  }, [
    attachCurrent,
    backfillDate,
    backfillOn,
    backfillTime,
    background,
    backgroundKind,
    itemsText,
    location,
    mode,
    note
  ]);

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
    () => shoppingOpen ? shoppingPlatformStats(api.entries, customPlatforms) : [],
    [api.entries, customPlatforms, shoppingOpen]
  );
  const shoppingPreview = useMemo(() => {
    const result = formatPurchaseLine({
      platform: shoppingPlatform,
      product: shoppingProduct.trim() || '商品',
      quantity: shoppingQuantity,
      amount: shoppingAmount
    });
    return 'line' in result ? result.line : null;
  }, [shoppingAmount, shoppingPlatform, shoppingProduct, shoppingQuantity]);
  // One spare suggestion replaces the current location while typing.
  const recent = useMemo(
    () => locationOpen ? recentLocations(api.entries, '', 7) : [],
    [api.entries, locationOpen]
  );
  const locationSuggestions = recent.filter(name => name !== location.trim()).slice(0, 6);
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

  useEffect(() => {
    if (!managingQuick) return;
    const frame = window.requestAnimationFrame(() => {
      const panel = quickPaletteRef.current;
      if (!panel) return;
      const firstTarget = panel.querySelector<HTMLElement>('.quick-chip, #quick-item-input');
      firstTarget?.focus({ preventScroll: true });
      panel.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [managingQuick]);

  useEffect(() => {
    if (!shoppingOpen && !linkHelper) return;
    const closeHelperOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (shoppingOpen) {
        setShoppingOpen(false);
        window.requestAnimationFrame(() => itemsInputRef.current?.focus({ preventScroll: true }));
      } else if (linkHelper) {
        const field = linkHelper.field;
        setLinkHelper(null);
        setEditingCommonLinkId(null);
        window.requestAnimationFrame(() => {
          (field === 'items' ? itemsInputRef.current : noteInputRef.current)?.focus({ preventScroll: true });
        });
      }
    };
    document.addEventListener('keydown', closeHelperOnEscape);
    return () => document.removeEventListener('keydown', closeHelperOnEscape);
  }, [linkHelper, shoppingOpen]);

  useEffect(() => {
    if (!managingQuick) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !quickPanelRef.current?.contains(target) &&
        !quickPaletteRef.current?.contains(target)
      ) closeQuickPalette(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (quickDeleteMode) {
        event.preventDefault();
        exitQuickDeleteMode();
      } else {
        closeQuickPalette(true);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [managingQuick, quickDeleteMode]);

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

  const toggleBackfill = () => {
    setFormError(null);
    if (backfillOn) {
      setBackfillOn(false);
      return;
    }
    const current = new Date();
    const defaults = backfillDefaults(current);
    setBackfillDate(defaults.date);
    setBackfillTime(defaults.time);
    // The currently running background belongs to now, not to the chosen past moment.
    setAttachCurrent(false);
    setBackfillOn(true);
    window.requestAnimationFrame(() => {
      if (window.matchMedia('(pointer: fine)').matches) {
        backfillDateRef.current?.focus({ preventScroll: true });
      }
    });
  };

  const chooseBackfillDate = (offsetDays: number) => {
    setBackfillDate(shiftDateKey(calendarToday, offsetDays));
    setFormError(null);
  };

  const toggleQuickItem = (item: string) => {
    setFormError(null);
    const input = itemsInputRef.current;
    const existing = parseItems(itemsText);
    if (existing.includes(item)) {
      const next = existing.filter((value) => value !== item).join('\n');
      setItemsText(next);
      if (input) {
        const caret = Math.min(input.selectionStart ?? next.length, next.length);
        restoreInputSelection(input, caret, caret);
      }
      return;
    }
    const inserted = insertLineAtSelection(
      itemsText,
      input?.selectionStart ?? itemsText.length,
      input?.selectionEnd ?? itemsText.length,
      item
    );
    setItemsText(inserted.value);
    if (input) restoreInputSelection(input, inserted.caret, inserted.caret);
  };

  const saveQuickItems = (next: string[]) => {
    setQuickItems(next);
    try {
      localStorage.setItem(QUICK_ITEMS_KEY, JSON.stringify(next));
      setQuickError('');
      notifyPreferencesEdited();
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

  const confirmDeleteQuickItems = () => {
    if (quickDeleteSelection.size === 0) return;
    const next = quickItems.filter((item) => !quickDeleteSelection.has(item));
    setQuickError('');
    saveQuickItems(next);
    resetQuickDelete();
    focusFirstQuickOption();
  };

  const openLinkHelper = (field: 'items' | 'note') => {
    setManagingQuick(false);
    setShoppingOpen(false);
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
    const input = linkHelper.field === 'items' ? itemsInputRef.current : noteInputRef.current;
    // Read the live selection at insert time: the user may have moved the
    // caret in the log while the helper was open. It is still the latest
    // caret even though focus briefly moved to the helper inputs.
    const start = Math.min(input?.selectionStart ?? linkHelper.start, current.length);
    const end = Math.min(Math.max(start, input?.selectionEnd ?? linkHelper.end), current.length);
    const next = `${current.slice(0, start)}${markup}${current.slice(end)}`;
    if (linkHelper.field === 'items') setItemsText(next);
    else setNote(next);
    const caret = start + markup.length;
    closeLinkHelper();
    if (formError) setFormError(null);
    if (input) restoreInputSelection(input, caret, caret);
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
    notifyPreferencesEdited();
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
      notifyPreferencesEdited();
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
    notifyPreferencesEdited();
    chooseShoppingPlatform(name);
    setCustomPlatformText('');
    setAddingPlatform(false);
  };

  const addPurchaseToComposer = () => {
    const result = formatPurchaseLine({
      platform: shoppingPlatform,
      product: shoppingProduct,
      quantity: shoppingQuantity,
      amount: shoppingAmount
    });
    if ('error' in result) {
      setShoppingError(result.error);
      return;
    }
    const input = itemsInputRef.current;
    const inserted = insertLineAtSelection(
      itemsText,
      input?.selectionStart ?? itemsText.length,
      input?.selectionEnd ?? itemsText.length,
      result.line
    );
    setItemsText(inserted.value);
    setShoppingProduct('');
    setShoppingQuantity('');
    setShoppingAmount('');
    setShoppingError(null);
    setShoppingOpen(false);
    setFormError(null);
    if (input) restoreInputSelection(input, inserted.caret, inserted.caret);
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    const resolvedBackground =
      mode === 'now'
        ? background.trim() || null
        : !backfillOn && attachCurrent && active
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
    let observedAt: number | undefined;
    if (backfillOn) {
      const resolved = resolveBackfill({
        date: backfillDate,
        time: backfillTime,
        boundaryHour: api.settings.dayBoundaryHour,
        now: new Date()
      });
      if (!resolved.ok) {
        setFormError(resolved.error);
        return;
      }
      observedAt = resolved.moment.observedAt;
    }
    const version = !navigator.locks && lastStoredDraft.current && !draftWriteFailed
      ? slot.current : undefined;
    if (version && localStorage.getItem(version) !== lastStoredDraft.current) {
      setFormError('这份草稿已在其他页面继续，请核对后再修改或保存。');
      return;
    }
    setSaving(true);
    setFormError(null);
    const submittedVersion = draftVersion.current;
    const submittedDraft = navigator.locks && !draftWriteFailed ? lastStoredDraft.current : null;
    const submittedKey = slot.current;
    try {
      const entry = await api.addEntry(draft, { draftVersion: version, observedAt });
      // A preference write failure must not turn a committed entry into a retry.
      if (draft.location) {
        try {
          localStorage.setItem(LAST_LOCATION_KEY, draft.location);
        } catch {
          // The location remains part of the saved entry.
        }
      }
      const stamp = formatClock(entry.observedAt, entry.offsetMinutes);
      const where = api.online ? '已保存在本机' : '当前离线，已保存在本机';
      if (entry.backfilled) {
        const landed = relativeDayLabel(entry.dayKey, logicalDay);
        showToast(`已补记到 ${landed} ${stamp} ${MODE_LABEL[entry.mode]} · ${where}`);
      } else {
        showToast(`${stamp} ${MODE_LABEL[entry.mode]} · ${where}`);
      }
      // A write can queue behind an import in another tab. Keep anything
      // typed while waiting, including a new mode, note, or location.
      if (draftVersion.current !== submittedVersion) {
        onSaved(entry.dayKey);
        return;
      }
      // The form may have unmounted while this save was waiting for the write lock.
      try {
        if (lastStoredDraft.current && localStorage.getItem(slot.current) === lastStoredDraft.current) {
          localStorage.removeItem(slot.current);
          lastStoredDraft.current = null;
        }
      } catch {
        setDraftWriteFailed(true);
      }
      setItemsText('');
      setNote('');
      setAttachCurrent(false);
      setBackground('');
      setBackfillOn(false);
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
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof EntryInsertError && submittedDraft && draftVersion.current !== submittedVersion) {
        try {
          if (localStorage.getItem(submittedKey) !== submittedDraft) {
            keepOther(submittedDraft);
            setFormError(message + '。未保存的上一笔已保留，可点「继续其他草稿」找回。');
            return;
          }
        } catch {
          setFormError(message + '。上一笔未能另存草稿，请复制保留：' + submittedDraft);
          return;
        }
      }
      setFormError(message);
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
              aria-invalid={Boolean(linkHelper.error)}
              aria-describedby={linkHelper.error ? 'link-helper-error' : undefined}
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
              aria-invalid={Boolean(linkHelper.error)}
              aria-describedby={linkHelper.error ? 'link-helper-error' : undefined}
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
        {linkHelper.error && <p id="link-helper-error" className="link-helper-error" role="alert">{linkHelper.error}</p>}
        {linkHelper.notice && <p className="link-helper-notice" role="status">{linkHelper.notice}</p>}
      </div>
    );
  };

  return (
    <section className="composer-column" aria-label="落笔">
      <header className="view-heading capture-heading">
        <div>
          <span className="eyebrow" aria-hidden="true">NOW, WRITE IT DOWN</span>
          <h1>此刻，写下来。</h1>
        </div>
        <p>不用组织过去，也不用猜开始。现在几点，就记几点。</p>
      </header>

      <div className={`composer-card paper-card mode-${mode}`}>
        <div className="composer-clock-row">
          <div>
            <span className="clock-kicker">记录时刻</span>
            <div className="big-clock" aria-label={`现在时间 ${formatClock(now.getTime(), offset)}`}>
              {formatClock(now.getTime(), offset)}
              <small>{String(now.getSeconds()).padStart(2, '0')}</small>
            </div>
          </div>
          <div className="day-stamp">
            <span className="day-stamp-date">
              <CalendarDays size={13} aria-hidden="true" />
              <time dateTime={logicalDay}>{formatDayTitle(logicalDay)}</time>
            </span>
            <button
              type="button"
              className={`backfill-toggle ${backfillOn ? 'is-active' : ''}`}
              aria-pressed={backfillOn}
              aria-controls="backfill-panel"
              onClick={toggleBackfill}
            >
              <History size={13} aria-hidden="true" /> {backfillOn ? '取消补记' : '补记'}
            </button>
            {isLateForCalendar && <small>夜深了，这一笔仍记在刚才那一天</small>}
          </div>
        </div>

        {backfillOn && (
          <div id="backfill-panel" className="backfill-panel" role="group" aria-label="补记时间">
            <div className="backfill-row">
              <label className="backfill-field">
                <span>补记日期</span>
                <input
                  id="backfill-date"
                  ref={backfillDateRef}
                  type="date"
                  value={backfillDate}
                  max={calendarToday}
                  onChange={(event) => {
                    setBackfillDate(event.target.value);
                    setFormError(null);
                  }}
                  aria-invalid={Boolean(backfill && !backfill.ok)}
                  aria-describedby="backfill-status"
                />
              </label>
              <label className="backfill-field">
                <span>时刻</span>
                <input
                  id="backfill-time"
                  type="time"
                  value={backfillTime}
                  onChange={(event) => {
                    setBackfillTime(event.target.value);
                    setFormError(null);
                  }}
                  aria-invalid={Boolean(backfill && !backfill.ok)}
                  aria-describedby="backfill-status"
                />
              </label>
              <div className="backfill-quick" role="group" aria-label="快速选择日期">
                {[
                  { days: 0, label: '今天' },
                  { days: -1, label: '昨天' },
                  { days: -2, label: '前天' }
                ].map(({ days, label }) => {
                  const dateKey = shiftDateKey(calendarToday, days);
                  return (
                    <button
                      key={days}
                      type="button"
                      className={`backfill-quick-button ${backfillDate === dateKey ? 'is-selected' : ''}`}
                      aria-pressed={backfillDate === dateKey}
                      onClick={() => chooseBackfillDate(days)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="backfill-foot">
              <span
                id="backfill-status"
                className={`backfill-status ${backfill && !backfill.ok ? 'is-error' : ''}`}
                aria-live="polite"
              >
                {backfillStatus}
              </span>
              <span className="backfill-hint">按所选时刻归档并标上「补记」；现在的背景状态保持原样。</span>
            </div>
          </div>
        )}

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
          <div className="field-label field-label-wrap" ref={quickPanelRef}>
            <label htmlFor="items-input">
              {mode === 'cutoff' ? '已经发生的事' : mode === 'now' ? '正在做的事' : '即将开始的事'}
            </label>
            <span className="field-label-tools">
              <small>一行一件，像在纸上写列表一样</small>
              <button
                type="button"
                className={`shopping-toggle ${shoppingOpen ? 'is-open' : ''}`}
                aria-expanded={shoppingOpen}
                onClick={() => {
                  const opening = !shoppingOpen;
                  setShoppingOpen(opening);
                  setShoppingError(null);
                  if (opening) {
                    setManagingQuick(false);
                    closeLinkHelper();
                  }
                }}
              >
                <ShoppingBasket size={14} /> 买一笔
              </button>
              <button
                type="button"
                ref={quickToggleRef}
                className={`inline-tool-button quick-toggle ${managingQuick ? 'is-open' : ''}`}
                aria-expanded={managingQuick}
                aria-controls="quick-palette"
                onClick={() => {
                  const opening = !managingQuick;
                  if (opening) {
                    setShoppingOpen(false);
                    closeLinkHelper();
                  }
                  resetQuickDelete();
                  setManagingQuick(opening);
                  setQuickError('');
                }}
              >
                <BookmarkPlus size={13} /> 常写
                {quickItems.length > 0 && <span className="quick-tool-count">{quickItems.length}</span>}
              </button>
              <button type="button" className="inline-tool-button" onClick={() => openLinkHelper('items')}>
                <Link2 size={13} /> 链接
              </button>
            </span>
          </div>
          <textarea
            id="items-input"
            ref={itemsInputRef}
            className="items-input"
            rows={4}
            wrap="off"
            value={itemsText}
            onChange={(event) => handleAutoPairChange('items', event)}
            placeholder={MODE_PLACEHOLDER[mode]}
            autoComplete="off"
            enterKeyHint="enter"
            onKeyDown={(event) => {
              if (handleAutoPairKeyDown(event, 'items')) return;
              editorKeyDown(event, 'items');
            }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={(event) => finishCompositionPair('items', event.currentTarget, event.data)}
            aria-invalid={Boolean(formError)}
            aria-describedby={formError ? 'composer-form-error' : undefined}
          />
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
                    aria-invalid={Boolean(shoppingError)}
                    aria-describedby={shoppingError ? 'shopping-helper-error' : undefined}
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
                    aria-invalid={Boolean(shoppingError)}
                    aria-describedby={shoppingError ? 'shopping-helper-error' : undefined}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addPurchaseToComposer();
                      }
                    }}
                  />
                </label>
                <label className="shopping-amount-field">
                  <span>金额（元，可空）</span>
                  <input
                    id="shopping-amount-input"
                    type="text"
                    inputMode="decimal"
                    maxLength={12}
                    value={shoppingAmount}
                    onChange={(event) => {
                      setShoppingAmount(event.target.value);
                      setShoppingError(null);
                    }}
                    placeholder="如：19.9"
                    autoComplete="off"
                    aria-invalid={Boolean(shoppingError)}
                    aria-describedby={shoppingError ? 'shopping-helper-error' : undefined}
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
              {shoppingError && <p id="shopping-helper-error" className="link-helper-error" role="alert">{shoppingError}</p>}
              <p className="shopping-preview">
                将写入：<code>{shoppingPreview ?? '填写内容后在这里预览'}</code>
              </p>
            </div>
          )}
            {managingQuick && (
              <div ref={quickPaletteRef} id="quick-palette" className="quick-palette" role="dialog" aria-label="常写事项">
                <div className="quick-manage-head">
                  <div>
                    <strong>我的常写</strong>
                    <span>
                      {quickDeleteMode
                        ? `选择要删除的事项 · 已选 ${quickDeleteSelection.size} 项`
                        : quickItems.length > 0
                          ? `共 ${quickItems.length} 项 · 已选 ${quickItems.filter((item) => selectedQuickItems.has(item)).length} 项`
                          : '只保留你亲手添加的事项，不会从日志自动生成。'}
                    </span>
                  </div>
                  <button type="button" className="icon-button-quiet" onClick={() => closeQuickPalette(true)} aria-label="收起常写">
                    <X size={15} />
                  </button>
                </div>
                {quickItems.length > 0 ? (
                  <div className="quick-manage-list quick-options" aria-label="我创建的常写事项">
                    {quickItems.map((item) => {
                      const selected = selectedQuickItems.has(item);
                      const markedForDelete = quickDeleteMode && quickDeleteSelection.has(item);
                      const active = quickDeleteMode ? markedForDelete : selected;
                      return (
                        <span
                          className={`quick-option ${selected && !quickDeleteMode ? 'is-selected' : ''} ${markedForDelete ? 'is-delete-selected' : ''}`}
                          key={item}
                        >
                          <button
                            type="button"
                            className={`quick-chip ${selected && !quickDeleteMode ? 'is-added' : ''}`}
                            aria-pressed={active}
                            aria-label={quickDeleteMode ? `${markedForDelete ? '取消选择' : '选择删除'}：${item}` : undefined}
                            title={quickDeleteMode
                              ? `${item} · ${markedForDelete ? '取消选择' : '选择删除'}`
                              : `${item} · ${selected ? '再点一次移出' : '点一下加入'}`}
                            onClick={() => {
                              if (quickDeleteMode) {
                                setQuickDeleteConfirm(false);
                                setQuickDeleteSelection((previous) => {
                                  const next = new Set(previous);
                                  if (next.has(item)) next.delete(item);
                                  else next.add(item);
                                  return next;
                                });
                              } else {
                                toggleQuickItem(item);
                              }
                            }}
                          >
                            <span className="quick-option-mark" aria-hidden="true">
                              {active && <Check size={12} strokeWidth={2.6} />}
                            </span>
                            <span className="quick-option-label">{item}</span>
                          </button>
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <p className="quick-empty">还没有常写。在下面写一个常用事项，以后就能一键加入。</p>
                )}
                {!quickDeleteMode && (
                <div className="quick-manage-add">
                  <label className="sr-only" htmlFor="quick-item-input">新的常写事项</label>
                  <input
                    id="quick-item-input"
                    type="text"
                    value={newQuickItem}
                    maxLength={40}
                    placeholder="自己写一个，比如：吃午饭"
                    autoComplete="off"
                    aria-invalid={Boolean(quickError)}
                    aria-describedby={quickError ? 'quick-manage-error' : undefined}
                    onChange={(event) => {
                      setNewQuickItem(event.target.value);
                      if (quickError) setQuickError('');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        createQuickItem();
                      } else if (event.key === 'Escape') {
                        closeQuickPalette(true);
                      }
                    }}
                  />
                  <button type="button" className="soft-button small" onClick={createQuickItem}>
                    <Plus size={13} /> 添加
                  </button>
                </div>
                )}
                {quickError && <p id="quick-manage-error" className="quick-manage-error" role="alert">{quickError}</p>}
                <div className="quick-palette-foot">
                  {quickDeleteMode ? (
                    <>
                      <span>
                        {quickDeleteConfirm
                          ? `再次确认：将删除这 ${quickDeleteSelection.size} 项常写。`
                          : quickDeleteSelection.size > 0
                            ? `已选 ${quickDeleteSelection.size} 项，可继续勾选；确认后才会删除。`
                            : '点事项前的圆圈，选择要删除的常写。'}
                      </span>
                      <div className="quick-palette-actions">
                        {quickDeleteConfirm ? (
                          <>
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => setQuickDeleteConfirm(false)}
                            >
                              返回
                            </button>
                            <button
                              type="button"
                              className="danger-button small quick-delete-confirm"
                              onClick={confirmDeleteQuickItems}
                            >
                              <Trash2 size={13} /> 确认删除（{quickDeleteSelection.size}）
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="text-button" onClick={exitQuickDeleteMode}>
                              取消
                            </button>
                            <button
                              type="button"
                              className="danger-button small quick-delete-submit"
                              disabled={quickDeleteSelection.size === 0}
                              onClick={() => setQuickDeleteConfirm(true)}
                            >
                              <Trash2 size={13} /> 删除所选{quickDeleteSelection.size > 0 ? `（${quickDeleteSelection.size}）` : ''}
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <span>点事项加入或移出 · 点空白处或按 Esc 收起。</span>
                      <div className="quick-palette-actions">
                        <button
                          type="button"
                          className="text-button danger-text quick-delete-start"
                          onClick={() => {
                            setQuickDeleteMode(true);
                            setQuickDeleteSelection(new Set());
                            setQuickDeleteConfirm(false);
                            setQuickError('');
                          }}
                        >
                          <Trash2 size={13} /> 批量删除
                        </button>
                        <button type="button" className="soft-button small" onClick={() => closeQuickPalette(true)}>
                          完成
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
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
                onChange={(event) => handleAutoPairChange('background', event)}
                onKeyDown={(event) => { handleAutoPairKeyDown(event, 'background'); }}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={(event) => finishCompositionPair('background', event.currentTarget, event.data)}
                placeholder={backgroundKind === 'waiting' ? '比如：AI 生成完成、等外卖' : '比如：看《一起同过窗 2》'}
                maxLength={160}
                autoComplete="off"
              />
              {!backfillOn && active && (
                <div className="active-background-inline">
                  <span>
                    {active.kind === 'waiting' ? <Hourglass size={15} /> : <Headphones size={15} />}{' '}
                    {active.kind === 'waiting' ? '正在等待' : '正在背景播放'}：{applyTyporaSmartDashes(active.label)}
                  </span>
                  <button type="button" className="text-button" onClick={stopBackground}>
                    <Square size={12} fill="currentColor" />{' '}
                    {active.kind === 'waiting' ? '结束等待' : '结束背景'}
                  </button>
                </div>
              )}
            </div>
          )}

          {!backfillOn && mode !== 'now' && active && (
            <div
              className="active-background-card"
              title={`${active.kind === 'waiting' ? '正在等待' : '背景仍在播放'}：${active.label}`}
            >
              <span className="background-icon">
                {active.kind === 'waiting' ? <Hourglass size={15} /> : <Headphones size={15} />}
              </span>
              <strong>{applyTyporaSmartDashes(active.label)}</strong>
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

          <div
            className="location-field-wrap"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setLocationOpen(false);
            }}
          >
            <div className="location-row">
              <MapPin size={16} aria-hidden="true" />
              <label htmlFor="location-input">地点</label>
              <input
                id="location-input"
                ref={locationInputRef}
                type="text"
                value={location}
                onChange={(event) => handleAutoPairChange('location', event)}
                onKeyDown={(event) => { handleAutoPairKeyDown(event, 'location'); }}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={(event) => finishCompositionPair('location', event.currentTarget, event.data)}
                onFocus={() => setLocationOpen(true)}
                placeholder="可选，例如：株洲"
                maxLength={80}
                autoComplete="off"
                aria-autocomplete="list"
                aria-controls="recent-location-suggestions"
              />
              {location && (
                <button
                  type="button"
                  className="location-clear"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    locationInputRef.current?.focus({ preventScroll: true });
                    setLocation('');
                    setLocationOpen(false);
                  }}
                  aria-label="清除地点"
                  title="清除地点"
                >
                  <X size={13} />
                </button>
              )}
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
                      locationInputRef.current?.focus({ preventScroll: true });
                      setLocation(name);
                      setLocationOpen(false);
                    }}
                  >
                    <MapPin size={11} aria-hidden="true" /> {applyTyporaSmartDashes(name)}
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
              onChange={(event) => handleAutoPairChange('note', event)}
              placeholder="此刻想到的…"
              onKeyDown={(event) => {
                if (handleAutoPairKeyDown(event, 'note')) return;
                editorKeyDown(event, 'note');
              }}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={(event) => finishCompositionPair('note', event.currentTarget, event.data)}
            />
          </div>
          {renderLinkHelper('note')}

          {resume && !saving && !draftWriteFailed && (
            <button type="button" className="soft-button small" onClick={resume}>继续其他草稿</button>
          )}
          {draftWriteFailed && (
            <p className="form-error" role="alert">草稿自动保存失败，请先复制内容再刷新或离开页面。</p>
          )}
          {formError && (
            <p id="composer-form-error" className="form-error" role="alert">{formError}</p>
          )}

          <div className="composer-submit-row">
            <span className="submit-hint">
              <span className="hotkey-hint"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 也可记下</span>
              {!draftWriteFailed && <span className="draft-saved-hint">草稿自动保留</span>}
            </span>
            <button type="submit" className="primary-button" disabled={saving || Boolean(api.storageError)}>
              <span>
                {saving
                  ? backfillOn ? '正在补记…' : '正在落笔…'
                  : `${backfillOn ? '补记这一笔' : '记下这一笔'} · ${MODE_LABEL[mode]}`}
              </span>
              <ArrowRight size={19} />
            </button>
          </div>
        </form>
      </div>

    </section>
  );
}
