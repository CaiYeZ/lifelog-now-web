import {
  BACKGROUND_KIND_LABEL,
  backgroundKindOf,
  type RevisionSnapshot
} from './types';

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

export type RevisionComparable = Pick<
  RevisionSnapshot,
  'items' | 'note' | 'background' | 'backgroundKind' | 'location'
>;

export interface RevisionDiff {
  hasChanges: boolean;
  itemLines: DiffLine[];
  noteLines: DiffLine[];
  backgroundBefore: string;
  backgroundAfter: string;
  backgroundChanged: boolean;
  locationBefore: string;
  locationAfter: string;
  locationChanged: boolean;
}

function diffLines(before: string[], after: string[]): DiffLine[] {
  const rows = before.length + 1;
  const cols = after.length + 1;
  const table = Array.from({ length: rows }, () => new Uint16Array(cols));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push({ kind: 'same', text: before[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: 'removed', text: before[i] });
      i += 1;
    } else {
      lines.push({ kind: 'added', text: after[j] });
      j += 1;
    }
  }
  while (i < before.length) lines.push({ kind: 'removed', text: before[i++] });
  while (j < after.length) lines.push({ kind: 'added', text: after[j++] });
  return lines;
}

function bgLabel(entry: RevisionComparable): string {
  return entry.background
    ? `${BACKGROUND_KIND_LABEL[backgroundKindOf(entry.backgroundKind)]}：${entry.background}`
    : '';
}

export function compareRevision(before: RevisionComparable, after: RevisionComparable): RevisionDiff {
  const itemLines = diffLines(before.items, after.items).filter((line) => line.kind !== 'same');
  const noteBefore = before.note ? before.note.split('\n') : [];
  const noteAfter = after.note ? after.note.split('\n') : [];
  const noteLines = diffLines(noteBefore, noteAfter).filter((line) => line.kind !== 'same');
  const backgroundBefore = bgLabel(before);
  const backgroundAfter = bgLabel(after);
  const locationBefore = before.location ?? '';
  const locationAfter = after.location ?? '';
  return {
    hasChanges:
      itemLines.length > 0 ||
      noteLines.length > 0 ||
      backgroundBefore !== backgroundAfter ||
      locationBefore !== locationAfter,
    itemLines,
    noteLines,
    backgroundBefore,
    backgroundAfter,
    backgroundChanged: backgroundBefore !== backgroundAfter,
    locationBefore,
    locationAfter,
    locationChanged: locationBefore !== locationAfter
  };
}
