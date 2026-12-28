import { containsMode, normalizeItems, normalizeNote, normalizeSingleLine } from './entries';
import { normalizeLegacyContent } from './legacy';
import { sanitizePreferences } from './preferences';
import { parseDateKey } from './time';
import type {
  BackupFile,
  Entry,
  LegacyDocument,
  LegacyRevision,
  PortablePreferences,
  RevisionSnapshot,
  SyncSnapshot
} from './types';
import { containsBackgroundKind } from './types';

export class InvalidBackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidBackupError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredString(obj: Record<string, unknown>, key: string, max = 200): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new InvalidBackupError(`字段 ${key} 不是有效的文本`);
  }
  return value;
}

function finiteNumber(obj: Record<string, unknown>, key: string, positive = false): number {
  const value = obj[key];
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (positive && value <= 0)
  ) {
    throw new InvalidBackupError(`字段 ${key} 不是有效的数字`);
  }
  return value;
}

function timestamp(obj: Record<string, unknown>, key: string, positive = true): number {
  const value = finiteNumber(obj, key, positive);
  if (!Number.isFinite(new Date(value).getTime())) {
    throw new InvalidBackupError(`字段 ${key} 超出有效日期范围`);
  }
  return value;
}

function nullableString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new InvalidBackupError(`字段 ${key} 不是文本`);
  return value;
}

function stringList(obj: Record<string, unknown>, key: string): string[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new InvalidBackupError(`字段 ${key} 不是文本列表`);
  }
  return normalizeItems(value as string[]);
}

function parseRevision(value: unknown): RevisionSnapshot {
  if (!isRecord(value)) throw new InvalidBackupError('记录版本格式错误');
  const rev = finiteNumber(value, 'rev', true);
  if (!Number.isSafeInteger(rev) || !Number.isSafeInteger(rev + 1)) {
    throw new InvalidBackupError('rev 必须是可安全递增的正整数');
  }
  const offsetMinutes = finiteNumber(value, 'offsetMinutes');
  if (!Number.isInteger(offsetMinutes) || offsetMinutes < -840 || offsetMinutes > 840) {
    throw new InvalidBackupError('时区偏移必须是 -840 到 840 之间的整数分钟');
  }
  const observedAt = timestamp(value, 'observedAt');
  if (!Number.isFinite(new Date(observedAt - offsetMinutes * 60_000).getTime())) {
    throw new InvalidBackupError('observedAt 换算到记录时区后超出有效日期范围');
  }
  const dayKey = requiredString(value, 'dayKey', 10);
  try {
    parseDateKey(dayKey);
  } catch {
    throw new InvalidBackupError('dayKey 不是有效日期');
  }
  if (!containsMode(value.mode)) throw new InvalidBackupError('未知的时间模式');
  const deletedAt =
    value.deletedAt === null || value.deletedAt === undefined
      ? null
      : timestamp(value, 'deletedAt', false);
  const background =
    value.background === null || value.background === undefined
      ? null
      : normalizeSingleLine(nullableString(value, 'background') ?? '') || null;
  if (value.backgroundKind !== undefined && !containsBackgroundKind(value.backgroundKind)) {
    throw new InvalidBackupError('未知的背景类型');
  }
  return {
    rev,
    updatedAt: timestamp(value, 'updatedAt'),
    updatedBy: requiredString(value, 'updatedBy', 200),
    observedAt,
    offsetMinutes,
    dayKey,
    mode: value.mode,
    items: stringList(value, 'items'),
    note: typeof value.note === 'string' ? normalizeNote(value.note) : '',
    background,
    backgroundKind: background
      ? (containsBackgroundKind(value.backgroundKind) ? value.backgroundKind : 'media')
      : undefined,
    location:
      value.location === null || value.location === undefined
        ? null
        : normalizeSingleLine(nullableString(value, 'location') ?? '', 80) || null,
    deletedAt
  };
}

function parseEntry(value: unknown): Entry {
  if (!isRecord(value)) throw new InvalidBackupError('日志条目格式错误');
  const id = requiredString(value, 'id', 200);
  const snapshot = parseRevision(value);
  const createdAt = timestamp(value, 'createdAt');
  const historyRaw = value.history ?? [];
  if (!Array.isArray(historyRaw)) throw new InvalidBackupError('history 必须是列表');
  return {
    ...snapshot,
    id,
    createdAt,
    ...(value.backfilled === true ? { backfilled: true } : {}),
    history: historyRaw.map(parseRevision)
  };
}

function parseLegacyRevision(value: unknown): LegacyRevision {
  if (!isRecord(value)) throw new InvalidBackupError('历史原稿版本格式错误');
  if (typeof value.content !== 'string' || value.content.length > 5_000_000) {
    throw new InvalidBackupError('历史原稿 content 不是有效文本');
  }
  return {
    content: normalizeLegacyContent(value.content),
    contentHash: requiredString(value, 'contentHash', 100),
    sourcePath: requiredString(value, 'sourcePath', 1000),
    importedAt: timestamp(value, 'importedAt')
  };
}

function parseLegacyDocument(value: unknown): LegacyDocument {
  if (!isRecord(value)) throw new InvalidBackupError('历史原稿格式错误');
  const dayKey = requiredString(value, 'dayKey', 10);
  try {
    parseDateKey(dayKey);
  } catch {
    throw new InvalidBackupError('历史原稿 dayKey 不是有效日期');
  }
  const historyRaw = value.history ?? [];
  if (!Array.isArray(historyRaw)) throw new InvalidBackupError('历史原稿 history 必须是列表');
  return {
    ...parseLegacyRevision(value),
    id: requiredString(value, 'id', 200),
    dayKey,
    history: historyRaw.map(parseLegacyRevision),
    deletedAt:
      value.deletedAt === null || value.deletedAt === undefined
        ? null
        : timestamp(value, 'deletedAt')
  };
}

function parseLegacyDocuments(value: Record<string, unknown>): LegacyDocument[] {
  if (value.legacyDocuments === undefined) return [];
  if (!Array.isArray(value.legacyDocuments)) {
    throw new InvalidBackupError('legacyDocuments 必须是列表');
  }
  return value.legacyDocuments.map(parseLegacyDocument);
}

export function parseBackupFile(value: unknown): BackupFile {
  if (!isRecord(value) || value.app !== 'lifelog-now' || value.schema !== 1) {
    throw new InvalidBackupError('这不是「此刻」的 v1 备份文件');
  }
  if (!Array.isArray(value.entries)) throw new InvalidBackupError('备份缺少 entries');
  const exportedAt =
    typeof value.exportedAt === 'number'
      ? timestamp(value, 'exportedAt', false)
      : Date.now();
  const preferences = value.preferences === undefined
    ? undefined
    : sanitizePreferences(value.preferences);
  if (value.preferences !== undefined && !preferences) {
    throw new InvalidBackupError('preferences 格式错误');
  }
  return {
    app: 'lifelog-now',
    schema: 1,
    exportedAt,
    entries: value.entries.map(parseEntry),
    legacyDocuments: parseLegacyDocuments(value),
    preferences: preferences ?? undefined
  };
}

// Display metadata only. Never truncate an invalid name into another device's group.
export function deviceGroupName(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 40 ? name : undefined;
}

export function parseSyncSnapshot(value: unknown): SyncSnapshot {
  if (!isRecord(value) || value.app !== 'lifelog-now-sync' || value.schema !== 1) {
    throw new InvalidBackupError('不是有效的同步快照');
  }
  const deviceId = requiredString(value, 'deviceId', 200);
  const deviceName = typeof value.deviceName === 'string'
    ? value.deviceName.trim().slice(0, 80)
    : '';
  if (!Array.isArray(value.entries)) throw new InvalidBackupError('同步快照缺少 entries');
  return {
    app: 'lifelog-now-sync',
    schema: 1,
    deviceId,
    deviceName: deviceName || null,
    deviceGroup: deviceGroupName(value.deviceGroup),
    generatedAt:
      typeof value.generatedAt === 'number'
        ? timestamp(value, 'generatedAt', false)
        : Date.now(),
    entries: value.entries.map(parseEntry),
    legacyDocuments: parseLegacyDocuments(value)
  };
}

export function makeBackupFile(
  entries: Entry[],
  now = Date.now(),
  legacyDocuments: LegacyDocument[] = [],
  preferences?: PortablePreferences
): BackupFile {
  return {
    app: 'lifelog-now',
    schema: 1,
    exportedAt: now,
    entries: structuredClone(entries),
    legacyDocuments: structuredClone(legacyDocuments),
    ...(preferences ? { preferences: structuredClone(preferences) } : {})
  };
}

export function makeSyncSnapshot(
  entries: Entry[],
  deviceId: string,
  now = Date.now(),
  legacyDocuments: LegacyDocument[] = [],
  deviceName: string | null = null,
  deviceGroup?: string
): SyncSnapshot {
  return {
    app: 'lifelog-now-sync',
    schema: 1,
    deviceId,
    deviceName: deviceName?.trim().slice(0, 80) || null,
    deviceGroup: deviceGroupName(deviceGroup),
    generatedAt: now,
    entries: structuredClone(entries),
    legacyDocuments: structuredClone(legacyDocuments)
  };
}
