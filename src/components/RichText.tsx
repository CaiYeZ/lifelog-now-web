import { textMatches } from '../domain/textMatches';
import { Fragment, type ReactNode } from 'react';
import { tokenizeInline } from '../domain/inline';
import { applyTyporaSmartDashes } from '../domain/typography';
import { LegacyAttachmentLink } from './LegacyAttachmentLink';

function highlighted(text: string, query: string, keyPrefix: string): ReactNode {
  const parts: ReactNode[] = [];
  let from = 0;
  let range: { start: number; end: number } | undefined;
  const emit = ({ start, end }: { start: number; end: number }) => {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(<mark key={`${keyPrefix}-mark-${start}`}>{text.slice(start, end)}</mark>);
    from = end;
  };
  for (const match of textMatches(text, query)) {
    if (range && match.start < range.end) range.end = match.end;
    else {
      if (range) emit(range);
      range = match;
    }
  }
  if (!range) return text;
  emit(range);
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/**
 * Display-time Markdown: the stored/exported string is never rewritten.
 * `links={false}` is for cards that are themselves buttons (no nested anchors).
 */
export function RichText({
  text,
  query = '',
  links = true,
  localLinkBase,
  smartDashes = true
}: {
  text: string;
  query?: string;
  links?: boolean;
  localLinkBase?: string;
  smartDashes?: boolean;
}) {
  const tokens = tokenizeInline(text);
  const displayQuery = smartDashes ? applyTyporaSmartDashes(query) : query;
  const pretty = (value: string) => (smartDashes ? applyTyporaSmartDashes(value) : value);
  // A match may include hidden Markdown delimiters or a link destination.
  // Show the source as inert text when no visible token can show the hit.
  const needle = displayQuery.trim().toLowerCase();
  if (!links && needle && !tokens.some(token => {
    const literal = token.type === 'code' || (token.type === 'link' && token.bare);
    return literal
      ? token.text.toLowerCase().includes(query.trim().toLowerCase())
      : pretty(token.text).toLowerCase().includes(needle);
  })) {
    const source = pretty(text);
    if (source.toLowerCase().includes(needle)) return <>{highlighted(source, displayQuery, 'source')}</>;
  }
  return (
    <>
      {tokens.map((token, index) => {
        if (token.type === 'link') {
          const labelText = token.bare ? token.text : pretty(token.text);
          const label = highlighted(
            labelText,
            token.bare ? query : displayQuery,
            `link-${index}`
          );
          if (!links) return <Fragment key={`link-${index}`}>{label}</Fragment>;
          if (token.kind === 'external' || token.kind === 'mailto') {
            return (
              <a
                key={`link-${index}`}
                className="inline-link"
                href={token.destination}
                target={token.kind === 'mailto' ? undefined : '_blank'}
                rel={token.kind === 'mailto' ? undefined : 'noopener noreferrer'}
                title={token.kind === 'mailto' ? '写邮件' : '在新窗口打开'}
              >
                {label}
              </a>
            );
          }
          if (token.kind === 'local' && localLinkBase) {
            return (
              <LegacyAttachmentLink
                key={`link-${index}`}
                label={token.text}
                sourcePath={localLinkBase}
                target={token.destination}
              />
            );
          }
          return (
            <span
              key={`link-${index}`}
              className={`inline-link is-${token.kind}`}
              title={token.kind === 'local' ? '相对链接：附件尚未接入网页' : '为安全起见，此链接不会打开'}
            >
              {label}
            </span>
          );
        }
        if (token.type === 'tag') {
          return (
            <span className="inline-tag" key={`tag-${index}`}>
              {highlighted(pretty(token.text), displayQuery, `tag-${index}`)}
            </span>
          );
        }
        if (token.type === 'strong') {
          return (
            <strong key={`strong-${index}`}>
              {highlighted(pretty(token.text), displayQuery, `strong-${index}`)}
            </strong>
          );
        }
        if (token.type === 'code') {
          return <code className="inline-code" key={`code-${index}`}>{highlighted(token.text, query, `code-${index}`)}</code>;
        }
        const visibleText = pretty(token.text);
        return (
          <Fragment key={`text-${index}`}>
            {highlighted(visibleText, displayQuery, `text-${index}`)}
          </Fragment>
        );
      })}
    </>
  );
}
