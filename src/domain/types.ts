export const LOG_MODES = ['cutoff', 'now', 'start'] as const;

export type LogMode = (typeof LOG_MODES)[number];

export interface LogDraft {
  mode: LogMode;
  items: string[];
  note: string;
  background: string | null;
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
  /** Earlier / conflicting versions kept by the merge algorithm. Never silently discarded. */
  history: RevisionSnapshot[];
}

export interface BackupFile {
  app: 'lifelog-now';
  schema: 1;
  exportedAt: number;
  entries: Entry[];
}

export interface SyncSnapshot {
  app: 'lifelog-now-sync';
  schema: 1;
  deviceId: string;
  generatedAt: number;
  entries: Entry[];
}

export interface LocalSettings {
  dayBoundaryHour: number;
  deviceName: string;
  googleClientId: string;
  driveFolderName: string;
  lastSyncAt: number | null;
}

export interface ActiveBackground {
  label: string;
  since: number;
  offsetMinutes: number;
  entryId: string;
}

export interface NewEntryInput {
  observedAt?: number;
  now?: Date;
  dayKey?: string;
  mode: LogMode;
  items: string[];
  note: string;
  background: string | null;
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
