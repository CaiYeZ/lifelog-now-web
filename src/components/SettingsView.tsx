import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Cloud,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Info,
  RefreshCw,
  Save,
  Shield,
  Smartphone,
  Upload
} from 'lucide-react';
import { makeBackupFile } from '../domain/backup';
import {
  countLegacyTimeBlocks,
  planLegacyImport,
  type LegacyImportBase,
  type ImportedLegacyFile
} from '../domain/legacy';
import { renderDailyMarkdown } from '../domain/markdown';
import { readPortablePreferences } from '../domain/preferences';
import { SYNC_EVERY_MAX, SYNC_EVERY_MIN } from '../domain/syncCadence';
import { currentDayKey, formatDateTime } from '../domain/time';
import {
  buildMarkdownArchive,
  chooseMarkdownDirectory,
  copyText,
  downloadBackup,
  downloadBlob,
  planMarkdownExport,
  supportsDirectoryExport,
  writeMarkdownExport,
  type MarkdownDirectoryPlan
} from '../services/downloads';
import { chooseLegacyFolder, readLegacyFolder } from '../services/legacyFolder';
import { rememberLegacyFolder } from '../services/legacyAttachments';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface LegacyPreview {
  base: LegacyImportBase;
  files: ImportedLegacyFile[];
  additions: number;
  updates: number;
  unchanged: number;
  skippedRecorded: number;
  eligibleFiles: number;
  timeBlocks: number;
  firstDay: string;
  lastDay: string;
}

function StorageStatus({ hasRecords }: { hasRecords: boolean }) {
  const [status, setStatus] = useState('查询中…');
  const [canRequest, setCanRequest] = useState(false);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);

  useEffect(() => {
    let active = true;
    async function checkPersistence() {
      try {
        const storage = navigator.storage;
        const enabled = await storage?.persisted?.();
        if (!active) return;
        setStatus(enabled === true ? '已启用' : enabled === false ? '未启用' : '无法查询');
        setCanRequest(enabled === false && typeof storage.persist === 'function');
      } catch {
        if (active) setStatus('无法查询');
      }
    }
    async function checkQuota() {
      try {
        const { usage, quota } = await navigator.storage?.estimate?.() ?? {};
        if (active && typeof usage === 'number' && typeof quota === 'number' &&
            Number.isFinite(quota) && quota > 0 && usage >= 0 && usage <= quota) {
          setEstimate({ usage, quota });
        }
      } catch {
        // Quota estimates are optional and independent of persistence.
      }
    }
    void checkPersistence();
    void checkQuota();
    return () => { active = false; };
  }, []);

  async function requestPersistence() {
    setCanRequest(false);
    setStatus('申请中…');
    try {
      const granted = await navigator.storage.persist();
      setStatus(granted ? '已启用' : '未获批准');
      setCanRequest(!granted);
    } catch {
      setStatus('申请失败，请稍后重试');
      setCanRequest(true);
    }
  }

  const ratio = estimate && estimate.usage / estimate.quota;
  return (
    <div role="group" aria-label="站点存储">
      <div className="backup-health" aria-live="polite">
        <span>持久存储：{status}</span>
        {canRequest && (
          <button type="button" className="soft-button small" onClick={requestPersistence}>申请持久存储</button>
        )}
        <span>{ratio === null ? '无法估算站点用量' : `站点配额已用约 ${Math.round(ratio * 1000) / 10}%`}</span>
        {ratio !== null && ratio >= 0.9 && (
          <strong>站点配额紧张，{hasRecords ? '建议先导出 JSON，再检查可用空间。' : '请检查可用空间。'}</strong>
        )}
      </div>
      <p className="settings-hint">
        配额和持久存储权限由同一来源的应用共享，包括同源的 Journey。持久存储可降低浏览器自动清理的风险，无法防止手动清除站点数据。
      </p>
    </div>
  );
}

// Display preference only. The sync engine always sees all snapshots.
const HIDDEN_DEVICES = 'lifelog.hiddenSyncDevices.v1';

function readHiddenDevices(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(HIDDEN_DEVICES) ?? '[]');
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200)) {
      return new Set(ids);
    }
  } catch {
    // Invalid or blocked storage must not conceal devices.
  }
  return new Set();
}

export function SettingsView({
  api,
  showToast,
  onInstall,
  canInstall
}: {
  api: LifeLogApi;
  showToast: (message: string, tone?: ToastTone) => void;
  onInstall: () => Promise<void>;
  canInstall: boolean;
}) {
  const { settings } = api;
  const [hiddenDevices, setHiddenDevices] = useState(readHiddenDevices);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === HIDDEN_DEVICES || event.key === null) setHiddenDevices(readHiddenDevices());
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);

  const changeDeviceList = (hideId?: string) => {
    if (hideId === api.deviceId) return;
    try {
      const next = hideId ? readHiddenDevices().add(hideId) : new Set<string>();
      if (hideId) localStorage.setItem(HIDDEN_DEVICES, JSON.stringify([...next]));
      else localStorage.removeItem(HIDDEN_DEVICES);
      setHiddenDevices(next);
    } catch {
      showToast('无法保存设备列表偏好，请检查浏览器存储。', 'error');
    }
  };

  const [deviceName, setDeviceName] = useState(settings.deviceName);
  const [boundary, setBoundary] = useState(settings.dayBoundaryHour);
  const [clientId, setClientId] = useState(settings.googleClientId);
  const [folderName, setFolderName] = useState(settings.driveFolderName);
  const [syncEveryText, setSyncEveryText] = useState(String(settings.syncEveryRecords));
  const [driveConfigOpen, setDriveConfigOpen] = useState(() => !settings.googleClientId.trim());
  const [busy, setBusy] = useState<string | null>(null);
  const [folderPlan, setFolderPlan] = useState<MarkdownDirectoryPlan | null>(null);
  const [legacyPreview, setLegacyPreview] = useState<LegacyPreview | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setClientId(settings.googleClientId);
    setFolderName(settings.driveFolderName);
  }, [settings.googleClientId, settings.driveFolderName, settings.driveRevision]);

  useEffect(() => {
    setSyncEveryText(String(settings.syncEveryRecords));
  }, [settings.syncEveryRecords]);

  const preferenceDirty =
    deviceName.trim() !== settings.deviceName || boundary !== settings.dayBoundaryHour;
  const driveDirty =
    clientId.trim() !== settings.googleClientId.trim() ||
    (folderName.trim() || 'Lifelog 同步') !== settings.driveFolderName;
  const hasRecords = api.entries.length > 0 || api.allLegacyDocuments.length > 0;
  const backupStale =
    !settings.lastBackupAt || Date.now() - settings.lastBackupAt > 30 * 86_400_000;
  const parsedSyncEvery = Number(syncEveryText.trim());
  const syncEveryValid =
    /^\d+$/.test(syncEveryText.trim()) &&
    parsedSyncEvery >= SYNC_EVERY_MIN &&
    parsedSyncEvery <= SYNC_EVERY_MAX;
  const syncEveryDirty = syncEveryValid && parsedSyncEvery !== settings.syncEveryRecords;

  const saveSyncEvery = (notify = true) => {
    if (!syncEveryValid) {
      setSyncEveryText(String(settings.syncEveryRecords));
      if (notify) {
        showToast(`同步频率需为 ${SYNC_EVERY_MIN}–${SYNC_EVERY_MAX} 之间的整数。`, 'info');
      }
      return;
    }
    if (syncEveryDirty) {
      api.updateSettings({ syncEveryRecords: parsedSyncEvery });
      setSyncEveryText(String(parsedSyncEvery));
      if (notify) showToast(`已设置：每保存 ${parsedSyncEvery} 条记录自动同步一次。`);
    }
  };

  const syncCadenceStatus = !syncEveryValid
    ? `请输入 ${SYNC_EVERY_MIN}–${SYNC_EVERY_MAX} 之间的整数`
    : syncEveryDirty
      ? '有未保存的频率修改，按回车或离开输入框即保存'
      : !api.online
        ? `当前离线，已累积 ${api.pendingSaves} 次保存`
        : !api.connected
          ? `尚未连接 Drive，已累积 ${api.pendingSaves} 次保存`
          : api.syncing
            ? '正在同步…'
            : !api.syncError && api.pendingSaves >= settings.syncEveryRecords
              ? `已达到 ${settings.syncEveryRecords} 次保存，即将自动同步`
              : `自上次同步后已累积 ${api.pendingSaves} / ${settings.syncEveryRecords} 次保存`;

  const savePreferences = () => {
    api.updateSettings({
      deviceName: deviceName.trim() || '我的设备',
      dayBoundaryHour: boundary
    });
    setDeviceName(deviceName.trim() || '我的设备');
    showToast('记录偏好已保存。新的作息界线只作用于之后写下的记录。');
  };

  const saveDriveSettings = async () => {
    try {
      if (!await api.saveDriveTarget(clientId.trim(), folderName.trim() || 'Lifelog 同步')) {
        showToast('另一页面已更改同步配置，请核对后再保存。', 'info');
        return;
      }
    } catch {
      showToast('保存同步配置失败，请重试。', 'error');
      return;
    }
    showToast('Google Drive 配置已保存在这台设备上。');
  };

  const syncNow = async () => {
    if (driveDirty) {
      showToast('请先保存上面的 Google Drive 配置，再连接同步。', 'info');
      return;
    }
    if (busy) return;
    setBusy('sync');
    try {
      const result = await api.syncWithDrive();
      if (result.partialMessage) {
        showToast(result.partialMessage, 'info');
        return;
      }
      showToast(
        `同步完成：本机快照已上传${result.conflicts ? `，保留了 ${result.conflicts} 处并行修改` : ''}。`
      );
    } catch (error) {
      showToast(messageOf(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const exportBackup = async () => {
    try {
      const { entries, legacyDocuments } = await api.readExportSnapshot('json');
      if (!entries.length && !legacyDocuments.length) {
        showToast('本机还没有可备份的记录。', 'info');
        return;
      }
      const backup = makeBackupFile(entries, Date.now(), legacyDocuments, readPortablePreferences());
      downloadBackup(backup, currentDayKey(new Date(), 0));
      api.updateSettings({ lastBackupAt: Date.now() });
      showToast(`已导出 ${backup.entries.length} 条记录、${backup.legacyDocuments.length} 份历史原稿的完整备份。`);
    } catch (error) {
      showToast(`导出失败：${messageOf(error)}`, 'error');
    }
  };

  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy('import');
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB，请确认选择了正确的文件。');
      const result = await api.importBackupText(await file.text());
      if (result.preferencesFailed) {
        showToast('记录与原稿已合并，偏好未完整恢复。请检查本机存储空间后重新导入同一份备份。', 'error');
        return;
      }
      showToast(
        `备份已合并：新增 ${result.added} 条，更新 ${result.updated} 条${result.conflicts ? `，保留 ${result.conflicts} 处并行修改` : ''}${result.legacyAdded || result.legacyUpdated ? `；历史原稿新增 ${result.legacyAdded}、更新 ${result.legacyUpdated} 份` : ''}${result.quickItemsAdded || result.commonLinksAdded ? `；偏好恢复常写 ${result.quickItemsAdded} 项、常用链接 ${result.commonLinksAdded} 个` : ''}。`
      );
    } catch (error) {
      showToast(`未导入：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const exportZip = async () => {
    setBusy('zip');
    try {
      const { entries } = await api.readExportSnapshot('markdown');
      if (!entries.some(entry => entry.deletedAt === null)) {
        showToast('还没有可导出的日志。', 'info');
        return;
      }
      const blob = await buildMarkdownArchive(entries);
      downloadBlob(blob, `lifelog-markdown-${currentDayKey(new Date(), 0)}.zip`);
      showToast('已打包 Markdown。它只是新日志的导出，不会改动原有 Lifelogs。');
    } catch (error) {
      showToast(`导出失败：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const chooseFolderForExport = async () => {
    setBusy('folder');
    try {
      const directory = await chooseMarkdownDirectory();
      if (!directory) {
        showToast('这个浏览器不支持选择文件夹，请改用 ZIP。', 'info');
        return;
      }
      const { entries } = await api.readExportSnapshot('markdown');
      const plan = await planMarkdownExport(entries, directory);
      if (!plan.total) {
        showToast('还没有可导出的日志。', 'info');
        return;
      }
      if (plan.conflicting.length === 0) {
        const result = await writeMarkdownExport(plan);
        showToast(`已写入 ${result.written} 份 Markdown，${result.unchanged} 份内容相同未改动${result.skipped ? `，另有 ${result.skipped} 份文件发生变化，已跳过` : ''}。`);
      } else {
        setFolderPlan(plan);
        showToast(`发现 ${plan.conflicting.length} 份同名但内容不同的文件，尚未写入。`, 'info');
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        showToast(`检查文件夹失败：${messageOf(error)}`, 'error');
      }
    } finally {
      setBusy(null);
    }
  };

  const applyFolderPlan = async (overwriteConflicts: boolean) => {
    if (!folderPlan || busy) return;
    if (
      overwriteConflicts &&
      !window.confirm(`将覆盖 ${folderPlan.conflicting.length} 份同名但内容不同的文件。建议先保留备份，确定继续吗？`)
    ) return;
    setBusy('folder');
    try {
      const result = await writeMarkdownExport(folderPlan, { overwriteConflicts });
      setFolderPlan(null);
      showToast(
        `已写入 ${result.written} 份 Markdown，${result.unchanged} 份内容相同${result.skipped ? `，跳过 ${result.skipped} 份不同文件` : ''}。`
      );
    } catch (error) {
      showToast(`写入失败：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const scanLegacyFolder = async () => {
    setBusy('legacy-scan');
    try {
      const folder = await chooseLegacyFolder();
      if (!folder) {
        showToast('这个浏览器不支持只读选择文件夹，请在桌面 Chrome 或 Edge 中打开。', 'info');
        return;
      }
      rememberLegacyFolder(folder);
      const files = await readLegacyFolder(folder);
      if (!files.length) {
        showToast('没有找到按 YYYY-MM-DD.md 命名的日志；未导入任何内容。', 'info');
        return;
      }
      const recordedDays = api.entries
        .filter((entry) => entry.deletedAt === null)
        .map((entry) => entry.dayKey);
      const plan = planLegacyImport(api.allLegacyDocuments, files, Date.now(), recordedDays);
      const skippedDays = new Set(plan.skippedRecorded.map((file) => file.dayKey));
      const eligibleFiles = files.filter((file) => !skippedDays.has(file.dayKey));
      setLegacyPreview({
        base: plan.base,
        files,
        additions: plan.additions.length,
        updates: plan.updates.length,
        unchanged: plan.unchanged.length,
        skippedRecorded: plan.skippedRecorded.length,
        eligibleFiles: eligibleFiles.length,
        timeBlocks: eligibleFiles.reduce((sum, file) => sum + countLegacyTimeBlocks(file.content), 0),
        firstDay: eligibleFiles[0]?.dayKey ?? files[0].dayKey,
        lastDay: eligibleFiles[eligibleFiles.length - 1]?.dayKey ?? files[files.length - 1].dayKey
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        showToast(`读取原稿失败：${messageOf(error)}`, 'error');
      }
    } finally {
      setBusy(null);
    }
  };

  const applyLegacyImport = async () => {
    if (!legacyPreview || busy) return;
    setBusy('legacy-import');
    try {
      const result = await api.importLegacyDocuments(legacyPreview.files, legacyPreview.base);
      setLegacyPreview(null);
      showToast(
        `历史原稿已保留：新增 ${result.added} 份，更新 ${result.updated} 份，内容未变 ${result.unchanged} 份${
          result.skippedRecorded ? `，跳过 ${result.skippedRecorded} 份已有新版记录的日期` : ''
        }。`
      );
    } catch (error) {
      setLegacyPreview(null);
      showToast(`导入原稿失败：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const copyToday = async () => {
    const today = currentDayKey(new Date(), settings.dayBoundaryHour);
    const markdown = renderDailyMarkdown(api.entries, today);
    if (!markdown) {
      showToast('今天还没有可复制的记录。', 'info');
      return;
    }
    try {
      await copyText(markdown);
      showToast('今天的原稿已复制，可以粘贴到 Typora。');
    } catch (error) {
      showToast(`复制失败：${messageOf(error)}`, 'error');
    }
  };

  const syncDevices = settings.lastSyncDevices?.length
    ? settings.lastSyncDevices
    : [{
        deviceId: api.deviceId,
        deviceName: settings.deviceName,
        generatedAt: settings.lastSyncAt ?? 0,
        isCurrent: true
      }];

  return (
    <div className="single-view settings-view">
      <header className="view-heading">
        <div>
          <span className="eyebrow" aria-hidden="true">KEEP IT SAFE</span>
          <h1>让它一直在你手里。</h1>
        </div>
        <p>记录先属于这台设备，再经由你自己的 Google Drive 和 GitHub 保存。没有第三方 Lifelog 服务器。</p>
      </header>

      <nav className="settings-jump-nav" aria-label="设置分区">
        {[
          ['settings-preferences', '作息与称呼'],
          ['settings-legacy', '历史原稿'],
          ['settings-drive', '同步'],
          ['settings-backup', '备份与恢复'],
          ['settings-install', '安装']
        ].map(([target, label]) => (
          <button
            key={target}
            type="button"
            aria-controls={target}
            onClick={() => {
              const section = document.getElementById(target);
              section?.querySelector('h2')?.focus({ preventScroll: true });
              section?.scrollIntoView({
                behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                block: 'start'
              });
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="settings-grid">
        <section id="settings-preferences" className="settings-card paper-card">
          <div className="settings-card-head">
            <div className="settings-icon icon-terracotta"><Clock size={20} /></div>
            <div>
              <h2 tabIndex={-1}>作息与称呼</h2>
              <p>深夜仍算哪一天，由你的生活决定。</p>
            </div>
          </div>
          <div className="settings-form-row">
            <label htmlFor="device-name">这台设备叫</label>
            <input
              id="device-name"
              type="text"
              value={deviceName}
              onChange={(event) => setDeviceName(event.target.value)}
              maxLength={40}
            />
          </div>
          <div className="settings-form-row">
            <label htmlFor="boundary-hour">一天从几点开始</label>
            <select
              id="boundary-hour"
              value={boundary}
              onChange={(event) => setBoundary(Number(event.target.value))}
            >
              {[0, 1, 2, 3, 4, 5, 6].map((hour) => (
                <option key={hour} value={hour}>
                  {hour === 0 ? '00:00（自然日）' : `${String(hour).padStart(2, '0')}:00`}
                </option>
              ))}
            </select>
          </div>
          <p className="settings-hint">
            例如界线是 04:00，凌晨 01:42 的记录仍归前一天。旧记录保存着写下时的日期归属，不会因修改此处而被搬走。
          </p>
          <div className="settings-actions">
            <span className="settings-save-state" role="status">
              {preferenceDirty ? '有未保存的修改' : '偏好已保存'}
            </span>
            <button type="button" className="primary-button compact-button" disabled={!preferenceDirty} onClick={savePreferences}>
              <Save size={16} /> 保存偏好
            </button>
          </div>
        </section>

        <section id="settings-legacy" className="settings-card paper-card settings-wide legacy-import-card">
          <div className="settings-card-head">
            <div className="settings-icon icon-ochre"><BookOpen size={20} /></div>
            <div>
              <h2 tabIndex={-1}>历史原稿 · 只读接入</h2>
              <p>把原 Lifelogs 中<strong>还没有新版记录</strong>的日期作为只读原稿带入。已有记录的日期会跳过；不改写旧稿，也不改原目录。</p>
            </div>
            <span className="connection-pill"><span className="status-dot" /> 已保留 {api.legacyDocuments.length} 份</span>
          </div>
          <div className="legacy-import-actions">
            <button
              type="button"
              className="soft-button"
              disabled={busy === 'legacy-scan' || busy === 'legacy-import'}
              onClick={() => void scanLegacyFolder()}
            >
              <FolderOpen size={16} /> {busy === 'legacy-scan' ? '正在核对，不会写入…' : '选择 Lifelogs 文件夹并预览'}
            </button>
            <span>桌面 Chrome / Edge 可用；只扫描根目录和 YYYY-MM 文件夹中的日期日志，<code>assets</code>、<code>CET-4</code> 等不会被导入。</span>
          </div>
          {legacyPreview && (
            <div className="legacy-import-preview" role="status">
              <div className="legacy-preview-title">
                <strong>核对完成，尚未写入</strong>
                <span>{legacyPreview.firstDay} 至 {legacyPreview.lastDay}</span>
              </div>
              <div className="legacy-preview-counts">
                <span><strong>{legacyPreview.eligibleFiles}</strong> 份可导入日期</span>
                <span><strong>{legacyPreview.timeBlocks}</strong> 个时间块</span>
                <span><strong>{legacyPreview.additions}</strong> 份将新增</span>
                <span><strong>{legacyPreview.updates}</strong> 份内容有变化</span>
                <span><strong>{legacyPreview.unchanged}</strong> 份内容相同</span>
                {legacyPreview.skippedRecorded > 0 && (
                  <span className="is-skipped"><strong>{legacyPreview.skippedRecorded}</strong> 份已有新版记录，将跳过</span>
                )}
              </div>
              <p className="settings-hint">
                只导入尚无新版记录的日期。已有新记录的日期不会导入原稿；有变化的旧原稿会保留上一个版本，原文里的次日报时、时间段、补记、个人符号和 Markdown 链接都按原样保存。
              </p>
              <div className="settings-actions">
                <button
                  type="button"
                  className="primary-button compact-button"
                  disabled={busy === 'legacy-import' || (legacyPreview.additions === 0 && legacyPreview.updates === 0)}
                  onClick={() => void applyLegacyImport()}
                >
                  {busy === 'legacy-import'
                    ? '正在保留原稿…'
                    : legacyPreview.additions === 0 && legacyPreview.updates === 0
                      ? legacyPreview.skippedRecorded > 0 && legacyPreview.eligibleFiles === 0
                        ? '没有可导入的空白日期'
                        : '内容已是最新'
                      : `确认导入 ${legacyPreview.additions + legacyPreview.updates} 份`}
                </button>
                <button type="button" className="soft-button" onClick={() => setLegacyPreview(null)}>取消</button>
              </div>
            </div>
          )}
          <p className="settings-hint">
            网页只请求读取所选文件夹，不会写回 Lifelogs。导入后的原稿会进入完整备份和 Google Drive 同步。原稿里的本地附件链接会在你重新选择文件夹后于本次会话内打开；关闭页面后需要再次授权。
          </p>
        </section>

        <section id="settings-drive" className="settings-card paper-card settings-wide">
          <div className="settings-card-head">
            <div className="settings-icon icon-blue"><Cloud size={20} /></div>
            <div>
              <h2 tabIndex={-1}>Google Drive 同步</h2>
              <p>一条设备写一份快照，彼此合并；只请求 <code>drive.file</code> 权限，不接触 Drive 里的其他文件。</p>
            </div>
            <span className={`connection-pill ${api.connected ? 'is-connected' : ''}`}>
              <span className="status-dot" /> {api.connected ? '本次会话已连接' : '尚未连接'}
            </span>
          </div>

          <div className="drive-config-head">
            <div>
              <strong>连接配置</strong>
              <span>{clientId.trim() ? '客户端 ID 已填写' : '第一次使用需要填写客户端 ID'}</span>
            </div>
            <button
              type="button"
              className="soft-button small"
              aria-expanded={driveConfigOpen}
              aria-controls="drive-config-fields"
              onClick={() => setDriveConfigOpen((open) => !open)}
            >
              {driveConfigOpen ? '收起配置' : '展开配置'}
              <ChevronDown
                size={15}
                aria-hidden="true"
                style={{ transform: driveConfigOpen ? 'rotate(180deg)' : 'none', transition: 'transform 150ms ease' }}
              />
            </button>
          </div>
          {driveConfigOpen && (
          <div className="drive-grid" id="drive-config-fields">
            <div className="settings-form-row full">
              <label htmlFor="client-id">Google OAuth 网页客户端 ID</label>
              <input
                id="client-id"
                type="text"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                placeholder="…apps.googleusercontent.com"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="settings-form-row full">
              <label htmlFor="drive-folder">专属同步文件夹名称</label>
              <input
                id="drive-folder"
                type="text"
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
                maxLength={80}
                placeholder="Lifelog 同步"
              />
            </div>
          </div>
          )}

          <div className="sync-cadence">
            <div className="sync-cadence-copy">
              <label htmlFor="sync-every-records">保存后自动同步</label>
              <span id="sync-cadence-hint">
                每保存 N 条记录后执行一次同步；1 表示每次保存都同步。修改、删除与结束背景也各计为一次保存。离线时先累积，联网并已连接 Drive 后再同步。
              </span>
            </div>
            <div className="sync-cadence-control">
              <span>每保存</span>
              <input
                id="sync-every-records"
                type="number"
                inputMode="numeric"
                min={SYNC_EVERY_MIN}
                max={SYNC_EVERY_MAX}
                step={1}
                value={syncEveryText}
                aria-describedby="sync-cadence-hint"
                onChange={(event) => setSyncEveryText(event.target.value)}
                onBlur={() => saveSyncEvery(false)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    saveSyncEvery();
                  }
                }}
              />
              <span>条记录同步一次</span>
              <button
                type="button"
                className="soft-button small"
                disabled={!syncEveryDirty}
                onClick={() => saveSyncEvery()}
              >
                保存频率
              </button>
            </div>
            <span className="sync-cadence-status" role="status">{syncCadenceStatus}</span>
          </div>

          <div className="sync-status-line" aria-live="polite">
            <span>
              {!api.online
                ? '当前离线：所有记录仍保存在本机，联网后再同步。'
                : api.syncing
                  ? '正在与 Google Drive 交换本机快照…'
                  : api.syncError
                    ? api.connected
                      ? '本次同步未完成，本机记录仍保留。可稍后点「立即同步」。'
                      : '本机记录仍保留，请重新连接 Drive 后同步。'
                    : api.lastSyncSummary ?? (settings.lastSyncAt ? '上次同步已完成，记录已与云端快照合并。' : '连接后，记录会自动上传到只属于这个应用的 Drive 文件夹。')}
            </span>
            {api.dirty && api.connected && <strong>有新的本机记录等待同步</strong>}
          </div>
          <div className="sync-meta" aria-label="上次同步时间与同步设备">
            <div className="sync-meta-item">
              <span className="sync-meta-label"><Clock size={13} aria-hidden="true" /> 上次同步</span>
              <strong className={`sync-meta-value ${settings.lastSyncAt ? '' : 'is-empty'}`}>
                {settings.lastSyncAt ? formatDateTime(settings.lastSyncAt) : '尚未同步'}
              </strong>
            </div>
            <div className="sync-meta-item">
              <span className="sync-meta-label"><Cloud size={13} aria-hidden="true" /> 同步设备</span>
              <span className="sync-device-list">
                {syncDevices.map((device) => {
                  const current = device.isCurrent || device.deviceId === api.deviceId;
                  if (!current && hiddenDevices.has(device.deviceId)) return null;
                  const displayName = current
                    ? settings.deviceName.trim() || '未命名设备'
                    : device.deviceName?.trim() || `设备 ${device.deviceId.slice(0, 6)}`;
                  return (
                    <span
                      className={`sync-device-chip ${current ? 'is-current' : ''}`}
                      key={device.deviceId}
                      title={device.deviceId}
                    >
                      <span>{displayName}</span>
                      {current ? <span className="sync-device-tag">本机</span> : (
                        <>
                          <small>#{device.deviceId.slice(-6)}</small>
                          <button
                            type="button"
                            className="remove-sync-device"
                            aria-label={`从列表移除 ${displayName} #${device.deviceId.slice(-6)}`}
                            aria-describedby="sync-device-help"
                            onClick={() => changeDeviceList(device.deviceId)}
                          >移除</button>
                        </>
                      )}
                    </span>
                  );
                })}
              </span>
            </div>
          </div>
          {(syncDevices.length > 1 || hiddenDevices.size > 0) && (
            <p className="settings-hint" id="sync-device-help">
              移除只影响当前浏览器的设备列表，不删除 Google Drive 快照或日志，不影响同步与合并。
              {hiddenDevices.size > 0 && (
                <button type="button" className="soft-button small" onClick={() => changeDeviceList()}>
                  恢复已移除的设备
                </button>
              )}
            </p>
          )}
          {api.syncError && (
            <p className="inline-alert error" role="alert"><AlertCircle size={16} /> {api.syncError}</p>
          )}
          {api.syncWarnings.map((warning) => (
            <p className="inline-alert warning" key={warning}><AlertCircle size={16} /> {warning}</p>
          ))}

          <div className="settings-actions split-actions">
            <button type="button" className="soft-button" disabled={!driveDirty} onClick={saveDriveSettings}>
              <Check size={16} /> 保存同步配置
            </button>
            <button
              type="button"
              className="primary-button compact-button"
              disabled={busy === 'sync' || api.syncing || !api.online || !clientId.trim() || driveDirty}
              onClick={() => void syncNow()}
            >
              {busy === 'sync' || api.syncing ? <RefreshCw size={16} className="spin" /> : <Cloud size={16} />}
              {busy === 'sync' || api.syncing ? '正在同步…' : api.connected ? '立即同步' : '连接 Drive 并同步'}
            </button>
          </div>

          <details className="setup-details">
            <summary>第一次使用，怎么取得客户端 ID？</summary>
            <ol>
              <li>在 Google Cloud Console 新建一个个人项目，并启用 <strong>Google Drive API</strong>。</li>
              <li>配置 OAuth 同意屏幕；应用仍在测试时，把自己的 Google 账号加为测试用户。</li>
              <li>创建「Web 应用」类型的 OAuth 客户端，不需要把客户端密钥放进本应用。</li>
              <li>把下面的来源加入「已授权的 JavaScript 来源」，再把生成的客户端 ID 填到上面。</li>
            </ol>
            <div className="origin-code"><span>{window.location.origin}</span></div>
            <p>如果还使用本地开发地址，按你浏览器地址栏实际使用的主机加入，例如 <code>http://127.0.0.1:5173</code> 与 <code>http://127.0.0.1:4173</code>（换成 localhost 打开则填 localhost）。安卓安装和离线缓存需要 HTTPS 网址。</p>
          </details>
        </section>

        <section id="settings-backup" className="settings-card paper-card settings-wide">
          <div className="settings-card-head">
            <div className="settings-icon icon-moss"><Shield size={20} /></div>
            <div>
              <h2 tabIndex={-1}>备份、Markdown 与恢复</h2>
              <p>同步不是备份。定期把完整备份放到你自己保管的地方。</p>
            </div>
          </div>

          <div className="backup-grid">
            <div className="backup-block">
              <div className="backup-title">
                <span className="settings-icon small icon-terracotta"><Download size={17} /></span>
                <div><strong>完整备份</strong><small>记录、原稿、历史版本与快捷偏好，含已删除内容和删除标记</small></div>
              </div>
              <div className="backup-actions">
                <button type="button" className="soft-button" onClick={exportBackup}>
                  <Download size={16} /> 导出 JSON
                </button>
                <button
                  type="button"
                  className="soft-button"
                  disabled={busy === 'import'}
                  onClick={() => backupInputRef.current?.click()}
                >
                  <Upload size={16} /> {busy === 'import' ? '导入中…' : '导入并合并'}
                </button>
                <input
                  ref={backupInputRef}
                  className="visually-hidden-input"
                  type="file"
                  accept="application/json,.json"
                  tabIndex={-1}
                  onChange={(event) => void importBackup(event)}
                />
              </div>
            </div>

            <div className="backup-block">
              <div className="backup-title">
                <span className="settings-icon small icon-moss"><FileText size={17} /></span>
                <div><strong>给 Typora 的 Markdown</strong><small>保留「截止 / 此刻 / 开始」的纸面写法</small></div>
              </div>
              <div className="backup-actions wrap">
                <button type="button" className="soft-button" disabled={busy === 'zip'} onClick={() => void exportZip()}>
                  <Download size={16} /> {busy === 'zip' ? '打包中…' : '下载 ZIP'}
                </button>
                {supportsDirectoryExport() && (
                  <button type="button" className="soft-button" disabled={busy === 'folder'} onClick={() => void chooseFolderForExport()}>
                    <FolderOpen size={16} /> {busy === 'folder' ? '正在核对…' : '写入所选文件夹'}
                  </button>
                )}
                <button type="button" className="soft-button" onClick={() => void copyToday()}>
                  <Copy size={16} /> 复制今日原稿
                </button>
              </div>
            </div>
          </div>
          {folderPlan && (
            <div className="export-conflict-panel" role="alert">
              <div className="export-conflict-head">
                <AlertTriangle size={18} />
                <div>
                  <strong>发现 {folderPlan.conflicting.length} 份同名但内容不同的文件，尚未写入</strong>
                  <span>新增 {folderPlan.missing.length} · 内容相同 {folderPlan.identical.length} · 需要决定 {folderPlan.conflicting.length}</span>
                </div>
              </div>
              <p className="export-conflict-files">
                不同文件：{[...folderPlan.conflicting.slice(0, 6)].join('、')}{folderPlan.conflicting.length > 6 ? ` 等 ${folderPlan.conflicting.length} 份` : ''}
              </p>
              <p className="settings-hint">
                默认只写新增文件，跳过不同的原文件。只有点“覆盖”并再次确认才会替换它们；建议先把这个文件夹备份好。
              </p>
              <div className="settings-actions">
                <button
                  type="button"
                  className="soft-button"
                  disabled={busy === 'folder'}
                  onClick={() => void applyFolderPlan(false)}
                >
                  <Check size={15} /> 只写新增和相同内容，跳过 {folderPlan.conflicting.length} 份不同文件
                </button>
                <button
                  type="button"
                  className="danger-button small"
                  disabled={busy === 'folder'}
                  onClick={() => void applyFolderPlan(true)}
                >
                  我已核对，覆盖 {folderPlan.conflicting.length} 份不同文件
                </button>
                <button type="button" className="text-button" onClick={() => setFolderPlan(null)}>取消</button>
              </div>
            </div>
          )}
          <div className="backup-health">
            <span>
              {settings.lastBackupAt
                ? `上次导出完整备份：${formatDateTime(settings.lastBackupAt)}`
                : '这台设备还没有导出过完整备份'}
            </span>
            {backupStale && hasRecords && (
              <strong>
                {settings.lastBackupAt
                  ? '距离上次完整备份已超过 30 天，建议再导出一份。'
                  : '记录只在这台设备里，建议现在导出一次。'}
              </strong>
            )}
          </div>
          <StorageStatus hasRecords={hasRecords} />
          <p className="settings-hint backup-warning">
            文件夹导出会先逐份核对：新增文件直接写入，内容相同的不动，同名但内容不同的必须由你明确决定。这里不会自动改写原有 Lifelogs。GitHub 留档由随附的电脑命令完成，见项目说明。
          </p>
        </section>

        <section id="settings-install" className="settings-card paper-card settings-wide install-card">
          <div className="settings-card-head">
            <div className="settings-icon icon-ochre"><Smartphone size={20} /></div>
            <div>
              <h2 tabIndex={-1}>把「此刻」带在身上</h2>
              <p>安卓安装后可离线打开。没有网络、电脑关机，都不影响你当场记下一笔。</p>
            </div>
          </div>
          <div className="install-row">
            <button type="button" className="primary-button compact-button" onClick={() => void onInstall()}>
              <Smartphone size={17} /> {canInstall ? '安装到这台设备' : '查看安装方法'}
            </button>
            <p>
              安卓 Chrome 打开 HTTPS 地址后，从菜单选「安装应用」或「添加到主屏幕」。电脑上使用同一个地址即可，无需另装桌面客户端。
            </p>
          </div>
          <div className="privacy-note">
            <Info size={16} />
            <span>日志只保存在当前浏览器／安装应用的本机存储中。不要清理本站数据；换手机、重装或清理前，先导出完整备份。</span>
          </div>
        </section>
      </div>
    </div>
  );
}
