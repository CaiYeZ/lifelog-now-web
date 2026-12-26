import { ChevronRight } from 'lucide-react';
import { formatClock } from '../domain/time';
import { MODE_LABEL, type Entry } from '../domain/types';
import { RichText } from './RichText';

/**
 * A scan-friendly table of contents for one day. The full manuscript stays
 * below; every item here is a shortcut to its complete record.
 */
export function DayGlance({
  entries,
  dayKey,
  todayKey,
  selectedEntryId,
  onSelect
}: {
  entries: Entry[];
  dayKey: string;
  todayKey: string;
  selectedEntryId: string | null;
  onSelect: (entryId: string) => void;
}) {
  if (entries.length === 0) return null;
  const first = entries[0];
  const last = entries[entries.length - 1];

  return (
    <section className="day-glance paper-card" aria-labelledby="day-glance-heading">
      <div className="day-glance-head">
        <div>
          <span className="eyebrow" aria-hidden="true">AT A GLANCE</span>
          <h2 id="day-glance-heading">
            {dayKey === todayKey ? '今天，做了什么' : '这一天，做了什么'}
          </h2>
        </div>
        <div className="day-glance-stats">
          <span><strong>{entries.length}</strong> 条记录</span>
          <span className="day-glance-range">
            {formatClock(first.observedAt, first.offsetMinutes)} — {formatClock(last.observedAt, last.offsetMinutes)}
          </span>
        </div>
      </div>
      <ol className="day-glance-list" aria-label="当天记录速览">
        {entries.map((entry) => {
          const selected = selectedEntryId === entry.id;
          const things = entry.items.length > 0
            ? entry.items
            : [
                entry.background?.trim()
                  || entry.note.split(/\r?\n/).find((line) => line.trim())
                  || '（无事项）'
              ];
          return (
            <li key={entry.id}>
              <button
                type="button"
                className={`day-glance-item timeline-${entry.mode} ${selected ? 'is-active' : ''}`}
                onClick={() => onSelect(entry.id)}
              >
                <time className="day-glance-time">
                  {formatClock(entry.observedAt, entry.offsetMinutes)}
                </time>
                <span className="day-glance-main">
                  <span className="day-glance-mode">
                    <span className={`mode-badge mode-badge-${entry.mode}`}>{MODE_LABEL[entry.mode]}</span>
                    {entry.location && (
                      <span className="day-glance-location">{entry.location}</span>
                    )}
                  </span>
                  <span className="day-glance-items">
                    {things.map((thing, index) => (
                      <span className="day-glance-thing" key={`${index}-${thing}`}>
                        <RichText text={thing} links={false} />
                      </span>
                    ))}
                  </span>
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
