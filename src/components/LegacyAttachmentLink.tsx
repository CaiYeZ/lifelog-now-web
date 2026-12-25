import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { resolveLegacyAttachment } from '../services/legacyAttachments';

interface AttachmentPreview {
  url: string;
  name: string;
  mime: string;
  mode: 'image' | 'pdf' | 'text' | 'file';
  text?: string;
}

function extensionOf(name: string): string {
  return name.toLowerCase().split('.').pop() ?? '';
}

function previewMode(file: File): AttachmentPreview['mode'] {
  const extension = extensionOf(file.name);
  if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'].includes(extension)) return 'image';
  if (file.type === 'application/pdf' || extension === 'pdf') return 'pdf';
  if (['md', 'txt', 'json', 'csv', 'log'].includes(extension)) return 'text';
  return 'file';
}

export function LegacyAttachmentLink({
  label,
  sourcePath,
  target
}: {
  label: string;
  sourcePath: string;
  target: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<AttachmentPreview | null>(null);

  useEffect(() => () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
  }, [preview]);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const file = await resolveLegacyAttachment(sourcePath, target);
      const mode = previewMode(file);
      const url = URL.createObjectURL(file);
      let text: string | undefined;
      if (mode === 'text') {
        if (file.size > 600_000) throw new Error('这个文本附件超过 600 KB，请保存到本机后查看。');
        text = await file.text();
      }
      setPreview({ url, name: file.name, mime: file.type, mode, text });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="inline-link is-local inline-attachment"
        onClick={() => void open()}
        disabled={busy}
        title="打开原稿中的本地附件（需先重新授权 Lifelogs 文件夹）"
      >
        {busy ? '正在读取…' : label}
      </button>
      {error && (
        <span className="attachment-error" role="alert">
          {error}
          <button type="button" onClick={() => setError('')} aria-label="关闭附件提示">
            <X size={12} />
          </button>
        </span>
      )}
      {preview && (
        <div className="attachment-overlay" role="presentation" onClick={() => setPreview(null)}>
          <div
            className="attachment-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`附件预览：${preview.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <strong>{preview.name}</strong>
              <button type="button" onClick={() => setPreview(null)} aria-label="关闭附件预览">
                <X size={18} />
              </button>
            </header>
            <div className="attachment-preview">
              {preview.mode === 'image' && <img src={preview.url} alt={preview.name} />}
              {preview.mode === 'pdf' && <iframe src={preview.url} title={preview.name} />}
              {preview.mode === 'text' && <pre>{preview.text}</pre>}
              {preview.mode === 'file' && (
                <p>这个类型的文件不会在网页中执行或预览，可以保存到本机后再用对应应用打开。</p>
              )}
            </div>
            <footer>
              <a href={preview.url} download={preview.name} className="soft-button">
                <Download size={15} /> 保存到本机
              </a>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
