export const LOG_MODES = ['cutoff', 'now', 'start'] as const;

export type LogMode = (typeof LOG_MODES)[number];

export const BACKGROUND_KINDS = ['media', 'waiting'] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];

export interface LogDraft {
  mode: LogMode;
  items: string[];
  note: string;
  background: string | null;
  /** Older drafts and records omit this and mean media background. */
  backgroundKind?: BackgroundKind;
  location: string | null;
}

/** The factual content of one observation. Time is when it was written, never a guessed interval. */
export interface RevisionContent {
  observedAt: number;
  offsetMinutes: number;
  /** Logical Lifelog day fixed when this observation was written (handles late nights). */
  dayKey: string;
  mode: LogMode;
  items: string[];
  note: string;
  background: string | null;
  backgroundKind?: BackgroundKind;
  location: string | null;
  deletedAt: number | null;
}

export interface RevisionSnapshot extends RevisionContent {
  rev: number;
  updatedAt: number;
  updatedBy: string;
}

export interface Entry extends RevisionSnapshot {
  id: string;
  createdAt: number;
  /** True when this was written afterwards for an earlier moment chosen by the user. */
  backfilled?: boolean;
  /** Earlier / conflicting versions kept by the merge algorithm. Never silently discarded. */
  history: RevisionSnapshot[];
}

export interface LegacyRevision {
  content: string;
  contentHash: string;
  sourcePath: string;
  importedAt: number;
}

/**
 * An imported Lifelog kept as the original Markdown manuscript. It is deliberately
 * separate from Entry: old notes contain intervals, missing times and personal
 * shorthand that must never be turned into guessed timestamps or durations.
 */
export interface LegacyDocument extends LegacyRevision {
  id: string;
  dayKey: string;
  history: LegacyRevision[];
  /** Kept as a tombstone so another device's snapshot cannot resurrect a deleted manuscript. */
  deletedAt?: number | null;
}

export interface PortablePreferences {
  quickItems: string[];
  commonLinks: { id: string; label: string; url: string }[];
  captureTimelineOrder: 'newest' | 'oldest';
  backgroundKind: BackgroundKind;
  customShoppingPlatforms: string[];
}

export interface BackupFile {
  app: 'lifelog-now';
  schema: 1;
  exportedAt: number;
  entries: Entry[];
  legacyDocuments: LegacyDocument[];
  preferences?: PortablePreferences;
}

export interface SyncSnapshot {
  app: 'lifelog-now-sync';
  schema: 1;
  deviceId: string;
  deviceName?: string | null;
  generatedAt: number;
  entries: Entry[];
  legacyDocuments: LegacyDocument[];
  /** Portable preferences carried from this device; absent in snapshots made before this field was added. */
  preferences?: PortablePreferences;
}

export interface SyncDeviceInfo {
  deviceId: string;
  deviceName: string | null;
  generatedAt: number;
  isCurrent: boolean;
}

export interface LocalSettings {
  driveRevision?: string;
  dayBoundaryHour: number;
  deviceName: string;
  googleClientId: string;
  driveFolderName: string;
  lastSyncAt: number | null;
  lastSyncDevices: SyncDeviceInfo[] | null;
  lastBackupAt: number | null;
  /** Run one automatic sync after every N local saves (1 = every save). */
  syncEveryRecords: number;
}

export interface ActiveBackground {
  label: string;
  kind: BackgroundKind;
  since: number;
  offsetMinutes: number;
  entryId: string;
}

export interface NewEntryInput {
  observedAt?: number;
  /** Timezone offset at `observedAt`; defaults to `now`'s offset. */
  offsetMinutes?: number;
  /** Marks a late, user-dated record. */
  backfilled?: boolean;
  now?: Date;
  dayKey?: string;
  mode: LogMode;
  items: string[];
  note: string;
  background: string | null;
  backgroundKind?: BackgroundKind;
  location: string | null;
}

export const MODE_LABEL: Record<LogMode, string> = {
  cutoff: '截止',
  now: '此刻',
  start: '开始'
};

export const MODE_HINT: Record<LogMode, string> = {
  cutoff: '到这时做了什么',
  now: '现在正在做什么',
  start: '从这一分钟开始'
};

export const MODE_PLACEHOLDER: Record<LogMode, string> = {
  cutoff: '写下已经发生的事，一行一件…',
  now: '写下现在正在做的事，一行一件…',
  start: '写下从这一分钟开始做的事…'
};

export const BACKGROUND_KIND_LABEL: Record<BackgroundKind, string> = {
  media: '背景播放',
  waiting: '正在等待'
};

export function backgroundKindOf(kind?: BackgroundKind): BackgroundKind {
  return kind === 'waiting' ? 'waiting' : 'media';
}

export function containsBackgroundKind(value: unknown): value is BackgroundKind {
  return value === 'media' || value === 'waiting';
}
