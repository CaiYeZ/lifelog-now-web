import { containsMode, normalizeItems, normalizeNote, normalizeSingleLine } from './entries';
import { parseDateKey } from './time';
import type {
  BackupFile,
  Entry,
  RevisionSnapshot,
  SyncSnapshot
} from './types';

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
  if (!Number.isInteger(rev)) throw new InvalidBackupError('rev 必须是整数');
  const offsetMinutes = finiteNumber(value, 'offsetMinutes');
  if (offsetMinutes < -840 || offsetMinutes > 840) {
    throw new InvalidBackupError('时区偏移超出范围');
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
      : finiteNumber(value, 'deletedAt');
  return {
    rev,
    updatedAt: finiteNumber(value, 'updatedAt', true),
    updatedBy: requiredString(value, 'updatedBy', 200),
    observedAt: finiteNumber(value, 'observedAt', true),
    offsetMinutes,
    dayKey,
    mode: value.mode,
    items: stringList(value, 'items'),
    note: typeof value.note === 'string' ? normalizeNote(value.note) : '',
    background:
      value.background === null || value.background === undefined
        ? null
        : normalizeSingleLine(nullableString(value, 'background') ?? '') || null,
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
  const createdAt = finiteNumber(value, 'createdAt', true);
  const historyRaw = value.history ?? [];
  if (!Array.isArray(historyRaw)) throw new InvalidBackupError('history 必须是列表');
  return {
    ...snapshot,
    id,
    createdAt,
    history: historyRaw.map(parseRevision)
  };
}

export function parseBackupFile(value: unknown): BackupFile {
  if (!isRecord(value) || value.app !== 'lifelog-now' || value.schema !== 1) {
    throw new InvalidBackupError('这不是「此刻」的 v1 备份文件');
  }
  if (!Array.isArray(value.entries)) throw new InvalidBackupError('备份缺少 entries');
  const exportedAt =
    typeof value.exportedAt === 'number' && Number.isFinite(value.exportedAt)
      ? value.exportedAt
      : Date.now();
  return {
    app: 'lifelog-now',
    schema: 1,
    exportedAt,
    entries: value.entries.map(parseEntry)
  };
}

export function parseSyncSnapshot(value: unknown): SyncSnapshot {
  if (!isRecord(value) || value.app !== 'lifelog-now-sync' || value.schema !== 1) {
    throw new InvalidBackupError('不是有效的同步快照');
  }
  const deviceId = requiredString(value, 'deviceId', 200);
  if (!Array.isArray(value.entries)) throw new InvalidBackupError('同步快照缺少 entries');
  return {
    app: 'lifelog-now-sync',
    schema: 1,
    deviceId,
    generatedAt:
      typeof value.generatedAt === 'number' && Number.isFinite(value.generatedAt)
        ? value.generatedAt
        : Date.now(),
    entries: value.entries.map(parseEntry)
  };
}

export function makeBackupFile(entries: Entry[], now = Date.now()): BackupFile {
  return {
    app: 'lifelog-now',
    schema: 1,
    exportedAt: now,
    entries: structuredClone(entries)
  };
}

export function makeSyncSnapshot(
  entries: Entry[],
  deviceId: string,
  now = Date.now()
): SyncSnapshot {
  return {
    app: 'lifelog-now-sync',
    schema: 1,
    deviceId,
    generatedAt: now,
    entries: structuredClone(entries)
  };
}
