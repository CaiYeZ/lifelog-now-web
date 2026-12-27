import { useEffect, useMemo, useRef, useState } from 'react';
import { History, LockKeyhole, MapPin, Trash2 } from 'lucide-react';
import { parseLegacyBlocks, type LegacyBlock } from '../domain/legacy';
import { formatDateTime } from '../domain/time';
import type { LegacyDocument } from '../domain/types';
import { RichText } from './RichText';

function Lines({
  lines,
  query = '',
  localLinkBase,
  smartDashes = true
}: {
  lines: string[];
  query?: string;
  localLinkBase?: string;
  smartDashes?: boolean;
}) {
  return (
    <>
      {lines.map((line, index) => (
        <TemplateLine
          key={`${index}-${line.slice(0, 20)}`}
          line={line}
          query={query}
          localLinkBase={localLinkBase}
          smartDashes={smartDashes}
          last={index === lines.length - 1}
        />
      ))}
    </>
  );
}

function TemplateLine({
  line,
  query,
  localLinkBase,
  smartDashes = true,
  last
}: {
  line: string;
  query: string;
  localLinkBase?: string;
  smartDashes?: boolean;
  last: boolean;
}) {
  return (
    <>
      <RichText text={line} query={query} localLinkBase={localLinkBase} smartDashes={smartDashes} />
      {last ? null : <br />}
    </>
  );
}

function LegacyBlocks({
  blocks,
  query = '',
  localLinkBase
}: {
  blocks: LegacyBlock[];
  query?: string;
  localLinkBase?: string;
}) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          return (
            <h4 className="legacy-time" key={`heading-${index}`}>
              <RichText text={block.text} query={query} localLinkBase={localLinkBase} />
            </h4>
          );
        }
        if (block.type === 'location') {
          return (
            <p className="legacy-location" key={`location-${index}`}>
              <span className="location-badge">
                <MapPin size={12} aria-hidden="true" />
                <RichText text={block.text} query={query} localLinkBase={localLinkBase} />
              </span>
            </p>
          );
        }
        if (block.type === 'list') {
          return (
            <ul className="legacy-list" key={`list-${index}`}>
              {block.items.map((item, itemIndex) => (
                <li key={`${itemIndex}-${item.slice(0, 20)}`}>
                  <RichText text={item} query={query} localLinkBase={localLinkBase} />
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'quote') {
          return (
            <blockquote className="legacy-quote" key={`quote-${index}`}>
              <Lines lines={block.lines} query={query} localLinkBase={localLinkBase} />
            </blockquote>
          );
        }
        if (block.type === 'code') {
          return (
            <pre className="legacy-code" key={`code-${index}`}>
              <Lines lines={block.lines} query={query} localLinkBase={localLinkBase} smartDashes={false} />
            </pre>
          );
        }
        if (block.type === 'rule') return <hr key={`rule-${index}`} />;
        return (
          <p className="legacy-paragraph" key={`paragraph-${index}`}>
            <Lines lines={block.lines} query={query} localLinkBase={localLinkBase} />
          </p>
        );
      })}
    </>
  );
}

export function LegacyDocumentView({
  document,
  query = '',
  onDelete
}: {
  document: LegacyDocument;
  query?: string;
  onDelete?: (base: LegacyDocument) => Promise<void>;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState<LegacyDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const blocks = useMemo(() => parseLegacyBlocks(document.content), [document.content]);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!query.trim()) return;
    const timer = window.setTimeout(() => {
      rootRef.current?.querySelector('mark')?.scrollIntoView({ block: 'center', behavior: 'auto' });
    }, 140);
    return () => window.clearTimeout(timer);
  }, [document.contentHash, document.id, query]);

  return (
    <section
      ref={rootRef}
      className="legacy-document"
      aria-label={`${document.dayKey} 历史原稿，只读`}
    >
      <div className="legacy-document-head">
        <div>
          <span className="legacy-kicker"><LockKeyhole size={13} /> 历史原稿 · 只读</span>
          <h3>{document.dayKey} 的原稿</h3>
        </div>
        <span className="legacy-source" title={document.sourcePath}>
          导入于 {formatDateTime(document.importedAt)}
        </span>
      </div>
      <div className="legacy-content">
        <LegacyBlocks blocks={blocks} query={query} localLinkBase={document.sourcePath} />
      </div>
      {document.history.length > 0 && (
        <details className="legacy-history">
          <summary><History size={14} /> 保留了 {document.history.length} 个更早的原稿版本</summary>
          {[...document.history].reverse().map((revision, index) => (
            <div className="legacy-history-version" key={`${revision.contentHash}-${index}`}>
              <strong>{formatDateTime(revision.importedAt)} · {revision.sourcePath}</strong>
              <pre>{revision.content}</pre>
            </div>
          ))}
        </details>
      )}
      {onDelete && (
        <div className="legacy-document-footer">
          {confirmingDelete ? (
            <div className="legacy-delete-confirm" role="alert">
              <span>删除这份原稿？删除后可以再次从原文件夹导入。</span>
              <button
                type="button"
                className="danger-button small"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  setDeleteError('');
                  try {
                    await onDelete(confirmingDelete);
                    setConfirmingDelete(null);
                  } catch (error) {
                    setConfirmingDelete(null);
                    setDeleteError(error instanceof Error ? error.message : String(error));
                    setDeleting(false);
                  }
                }}
              >
                {deleting ? '正在删除…' : '确认删除'}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={deleting}
                onClick={() => setConfirmingDelete(null)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="text-button danger-text legacy-delete-button"
              onClick={() => { setDeleteError(''); setConfirmingDelete(document); }}
            >
              <Trash2 size={14} /> 删除原稿
            </button>
          )}
          {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
        </div>
      )}
    </section>
  );
}
