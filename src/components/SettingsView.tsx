import { useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  Check,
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
import { generateMarkdownFiles, renderDailyMarkdown } from '../domain/markdown';
import { currentDayKey, formatDateTime } from '../domain/time';
import {
  buildMarkdownArchive,
  copyText,
  downloadBackup,
  downloadBlob,
  exportMarkdownToDirectory,
  supportsDirectoryExport
} from '../services/downloads';
import type { LifeLogApi } from '../state/useLifeLog';
import type { ToastTone } from './Toast';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  const [deviceName, setDeviceName] = useState(settings.deviceName);
  const [boundary, setBoundary] = useState(settings.dayBoundaryHour);
  const [clientId, setClientId] = useState(settings.googleClientId);
  const [folderName, setFolderName] = useState(settings.driveFolderName);
  const [busy, setBusy] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const preferenceDirty =
    deviceName.trim() !== settings.deviceName || boundary !== settings.dayBoundaryHour;
  const driveDirty =
    clientId.trim() !== settings.googleClientId.trim() ||
    (folderName.trim() || 'Lifelog 同步') !== settings.driveFolderName;

  const savePreferences = () => {
    api.updateSettings({
      deviceName: deviceName.trim() || '我的设备',
      dayBoundaryHour: boundary
    });
    setDeviceName(deviceName.trim() || '我的设备');
    showToast('记录偏好已保存。新的作息界线只作用于之后写下的记录。');
  };

  const saveDriveSettings = () => {
    api.updateSettings({
      googleClientId: clientId.trim(),
      driveFolderName: folderName.trim() || 'Lifelog 同步'
    });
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
      showToast(
        `同步完成：本机快照已上传${result.conflicts ? `，保留了 ${result.conflicts} 处并行修改` : ''}。`
      );
    } catch (error) {
      showToast(messageOf(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const exportBackup = () => {
    if (!api.entries.length) {
      showToast('本机还没有可备份的记录。', 'info');
      return;
    }
    const backup = makeBackupFile(api.entries);
    downloadBackup(backup, currentDayKey(new Date(), 0));
    showToast(`已导出 ${api.entries.length} 条记录（含历史版本）的完整备份。`);
  };

  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy('import');
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB，请确认选择了正确的文件。');
      const result = await api.importBackupText(await file.text());
      showToast(
        `备份已合并：新增 ${result.added} 条，更新 ${result.updated} 条${result.conflicts ? `，保留 ${result.conflicts} 处并行修改` : ''}。`
      );
    } catch (error) {
      showToast(`未导入：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const exportZip = async () => {
    if (!generateMarkdownFiles(api.entries).length) {
      showToast('还没有可导出的日志。', 'info');
      return;
    }
    setBusy('zip');
    try {
      const blob = await buildMarkdownArchive(api.entries);
      downloadBlob(blob, `lifelog-markdown-${currentDayKey(new Date(), 0)}.zip`);
      showToast('已打包 Markdown。它只是新日志的导出，不会改动原有 Lifelogs。');
    } catch (error) {
      showToast(`导出失败：${messageOf(error)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const exportFolder = async () => {
    if (!generateMarkdownFiles(api.entries).length) {
      showToast('还没有可导出的日志。', 'info');
      return;
    }
    setBusy('folder');
    try {
      const count = await exportMarkdownToDirectory(api.entries);
      if (count === null) showToast('这个浏览器不支持选择文件夹，请改用 ZIP。', 'info');
      else showToast(`已把 ${count} 份 Markdown 写入你选择的文件夹。`);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        showToast(`导出失败：${messageOf(error)}`, 'error');
      }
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

  return (
    <div className="single-view settings-view">
      <header className="view-heading">
        <div>
          <span className="eyebrow">KEEP IT SAFE</span>
          <h1>让它一直在你手里。</h1>
        </div>
        <p>记录先属于这台设备，再经由你自己的 Google Drive 和 GitHub 保存。没有第三方 Lifelog 服务器。</p>
      </header>

      <div className="settings-grid">
        <section className="settings-card paper-card">
          <div className="settings-card-head">
            <div className="settings-icon icon-terracotta"><Clock size={20} /></div>
            <div>
              <h2>作息与称呼</h2>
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
            <button type="button" className="primary-button compact-button" disabled={!preferenceDirty} onClick={savePreferences}>
              <Save size={16} /> 保存偏好
            </button>
          </div>
        </section>

        <section className="settings-card paper-card settings-wide">
          <div className="settings-card-head">
            <div className="settings-icon icon-blue"><Cloud size={20} /></div>
            <div>
              <h2>Google Drive 同步</h2>
              <p>一条设备写一份快照，彼此合并；只请求 <code>drive.file</code> 权限，不接触 Drive 里的其他文件。</p>
            </div>
            <span className={`connection-pill ${api.connected ? 'is-connected' : ''}`}>
              <span className="status-dot" /> {api.connected ? '本次会话已连接' : '尚未连接'}
            </span>
          </div>

          <div className="drive-grid">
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

          <div className="sync-status-line" aria-live="polite">
            <span>
              {!api.online
                ? '当前离线：所有记录仍保存在本机，联网后再同步。'
                : api.syncing
                  ? '正在与 Google Drive 交换本机快照…'
                  : api.lastSyncSummary ?? (settings.lastSyncAt ? `上次同步：${formatDateTime(settings.lastSyncAt)}` : '连接后，记录会自动上传到只属于这个应用的 Drive 文件夹。')}
            </span>
            {api.dirty && api.connected && <strong>有新的本机记录等待同步</strong>}
          </div>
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

        <section className="settings-card paper-card settings-wide">
          <div className="settings-card-head">
            <div className="settings-icon icon-moss"><Shield size={20} /></div>
            <div>
              <h2>备份、Markdown 与恢复</h2>
              <p>同步不是备份。定期把完整备份放到你自己保管的地方。</p>
            </div>
          </div>

          <div className="backup-grid">
            <div className="backup-block">
              <div className="backup-title">
                <span className="settings-icon small icon-terracotta"><Download size={17} /></span>
                <div><strong>完整备份</strong><small>全部记录、历史版本，可重新导入</small></div>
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
                  <button type="button" className="soft-button" disabled={busy === 'folder'} onClick={() => void exportFolder()}>
                    <FolderOpen size={16} /> {busy === 'folder' ? '写入中…' : '写入所选文件夹'}
                  </button>
                )}
                <button type="button" className="soft-button" onClick={() => void copyToday()}>
                  <Copy size={16} /> 复制今日原稿
                </button>
              </div>
            </div>
          </div>
          <p className="settings-hint backup-warning">
            建议先导出到单独的空文件夹或 <code>archive-preview</code>，用 Typora 核对后再决定是否放进原目录。这里不会自动覆盖或改写原有 Lifelogs。GitHub 留档由随附的电脑命令完成，见项目说明。
          </p>
        </section>

        <section className="settings-card paper-card settings-wide install-card">
          <div className="settings-card-head">
            <div className="settings-icon icon-ochre"><Smartphone size={20} /></div>
            <div>
              <h2>把「此刻」带在身上</h2>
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
