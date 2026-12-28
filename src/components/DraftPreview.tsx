import { useState } from 'react';
import { Headphones, Hourglass, MapPin } from 'lucide-react';
import { draftIsEmpty } from '../domain/entries';
import { formatClock, formatDayTitle } from '../domain/time';
import {
  BACKGROUND_KIND_LABEL,
  MODE_LABEL,
  backgroundKindOf,
  type LogDraft
} from '../domain/types';
import { RichText } from './RichText';

export interface DraftPreviewData {
  draft: LogDraft;
  observedAt: number;
  offsetMinutes: number;
  dayKey: string;
  backfilled?: boolean;
}

/**
 * The right-hand sheet mirrors what the saved entry will read like. It is a
 * preview, not a second storage location: clearing or leaving does not save it.
 */
export function DraftPreview({ preview }: { preview: DraftPreviewData | null }) {
  const [expanded, setExpanded] = useState(false);
  const draft = preview?.draft;
  const empty = !draft || draftIsEmpty(draft);
  const backgroundKind = backgroundKindOf(draft?.backgroundKind);

  return (
    <aside className="draft-preview-column" data-expanded={expanded} aria-labelledby="draft-preview-heading">
      <div className="draft-preview-heading">
        <div className="draft-preview-head">
          <div>
            <h2 id="draft-preview-heading">成稿预览</h2>
          </div>
          <button
            type="button"
            className="preview-toggle"
            aria-expanded={expanded}
            aria-controls="draft-preview-body"
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? '收起' : '展开'}<span className="sr-only">成稿预览</span>
          </button>
          <span className="draft-preview-status"><span aria-hidden="true" /> 实时</span>
        </div>
        <p className="draft-preview-intro">
          左边写下什么，右边就排成最终读到的样子。
        </p>
      </div>

      <div id="draft-preview-body" className="draft-preview-body">
        <article className={`draft-paper paper-card ${empty ? 'is-empty' : ''} ${draft ? `mode-${draft.mode}` : ''}`} aria-label="当前草稿的成稿预览">
        {preview && draft ? (
          <>
            <header className="draft-paper-head">
              <div className="draft-paper-when">
                <time className="draft-time">{formatClock(preview.observedAt, preview.offsetMinutes)}</time>
                <span className={`mode-badge mode-badge-${draft.mode}`}>{MODE_LABEL[draft.mode]}</span>
                {preview.backfilled && (
                  <span className="backfill-badge" title="事后补记：记录时刻是你选择的过去时刻">补记</span>
                )}
              </div>
              {draft.location && (
                <span className="draft-location">
                  <MapPin size={13} aria-hidden="true" /> {draft.location}
                </span>
              )}
            </header>
            <p className="draft-date">{formatDayTitle(preview.dayKey)}</p>
            {empty ? (
              <div className="draft-empty">
                <p>还没有写下内容。</p>
                <span>开始落笔，这里会立刻出现成稿。</span>
              </div>
            ) : (
              <div className="draft-content">
                {draft.items.length > 0 && (
                  <ul className="draft-items">
                    {draft.items.map((item, index) => (
                      <li key={`${index}-${item}`}><RichText text={item} /></li>
                    ))}
                  </ul>
                )}
                {draft.background && (
                  <div className="draft-background">
                    {backgroundKind === 'waiting' ? <Hourglass size={15} /> : <Headphones size={15} />}
                    <span>
                      {BACKGROUND_KIND_LABEL[backgroundKind]}：<RichText text={draft.background} />
                    </span>
                  </div>
                )}
                {draft.note && (
                  <blockquote className="draft-note"><RichText text={draft.note} /></blockquote>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="draft-empty">
            <p>正在准备预览…</p>
          </div>
        )}
        </article>
        <p className="draft-preview-foot">
          {preview?.backfilled
            ? '预览不会单独保存；点击「补记这一笔」才会写入所选日期。'
            : '预览不会单独保存；点击「记下这一笔」才会写入今日。'}
        </p>
      </div>
    </aside>
  );
}
