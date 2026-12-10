import type { ExtractedLine } from './extract.js';

/** Bump when chunking changes: stored documents are re-indexed automatically on startup. */
export const CHUNKER_VERSION = 2;

export interface Chunk {
  idx: number;
  kind: 'prose' | 'table';
  headingPath: string;
  pageStart: number;
  pageEnd: number;
  text: string;
}

const TARGET_CHARS = 1200;
const MAX_CHARS = 1800;
/** Sections shorter than this are merged into the next; larger ones keep their own heading path. */
const MIN_CHARS = 150;
const OVERLAP_CHARS = 200;
const MIN_CONTENT_CHARS = 20;

interface Line {
  page: number;
  text: string;
}

function splitLongLine(line: Line, maxLen: number): Line[] {
  if (line.text.length <= maxLen) return [line];
  const parts: Line[] = [];
  let remaining = line.text;
  while (remaining.length > maxLen) {
    const slice = remaining.slice(0, maxLen);
    const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
    let at = sentenceEnd > maxLen * 0.4 ? sentenceEnd + 1 : slice.lastIndexOf(' ');
    if (at <= 0) at = maxLen;
    parts.push({ page: line.page, text: remaining.slice(0, at).trim() });
    remaining = remaining.slice(at).trim();
  }
  if (remaining) parts.push({ page: line.page, text: remaining });
  return parts;
}

const contentLength = (text: string) => text.replace(/\s/g, '').length;

export function chunkDocument(lines: ExtractedLine[]): Chunk[] {
  const chunks: Chunk[] = [];
  const stack: { level: number; text: string }[] = [];

  let prose: Line[] = [];
  let prosePath = '';
  let table: Line[] = [];

  const currentPath = () => stack.map((h) => h.text).join(' › ');

  const emit = (kind: Chunk['kind'], headingPath: string, body: Line[]) => {
    const text = body.map((l) => l.text).join('\n').trim();
    if (contentLength(text) < MIN_CONTENT_CHARS) return;
    chunks.push({
      idx: chunks.length,
      kind,
      headingPath,
      pageStart: Math.min(...body.map((l) => l.page)),
      pageEnd: Math.max(...body.map((l) => l.page)),
      text,
    });
  };

  const flushProse = () => {
    if (prose.length === 0) return;
    const lines = prose.flatMap((l) => splitLongLine(l, MAX_CHARS));
    let start = 0;
    while (start < lines.length) {
      let end = start;
      let len = 0;
      while (end < lines.length && (end === start || len + lines[end]!.text.length + 1 <= TARGET_CHARS)) {
        len += lines[end]!.text.length + 1;
        end++;
      }
      emit('prose', prosePath, lines.slice(start, end));
      if (end >= lines.length) break;
      // Overlap a few whole lines so a sentence split across chunks stays retrievable.
      let back = end;
      let overlap = 0;
      while (back > start + 1 && overlap + lines[back - 1]!.text.length <= OVERLAP_CHARS) {
        overlap += lines[back - 1]!.text.length + 1;
        back--;
      }
      start = back;
    }
    prose = [];
  };

  const flushTable = () => {
    if (table.length === 0) return;
    // A caption line may precede the first row; fold it into the header.
    const firstRow = table.findIndex((l) => l.text.includes(' | '));
    if (firstRow > 0) {
      const caption = table.slice(0, firstRow).map((l) => l.text).join(' ');
      table = table.slice(firstRow);
      table[0] = { page: table[0]!.page, text: `${caption}\n${table[0]!.text}` };
    }
    // The first row of a table block is its header; repeat it in every chunk so rows keep their meaning.
    const [header, ...rows] = table;
    const path = currentPath();
    if (rows.length === 0) {
      emit('table', path, [header!]);
    } else {
      let group: Line[] = [];
      let len = header!.text.length;
      for (const row of rows) {
        if (group.length > 0 && len + row.text.length + 1 > TARGET_CHARS) {
          emit('table', path, [header!, ...group]);
          group = [];
          len = header!.text.length;
        }
        group.push(row);
        len += row.text.length + 1;
      }
      emit('table', path, [header!, ...group]);
    }
    table = [];
  };

  for (const line of lines) {
    if (line.kind === 'table') {
      if (prose.length > 0 && table.length === 0) {
        // A short prose line right before a table is usually its caption: keep it with the table.
        const last = prose[prose.length - 1]!;
        if (last.text.length <= 120 && /:$|table/i.test(last.text)) {
          prose.pop();
          flushProse();
          table.push({ page: last.page, text: last.text });
        } else {
          flushProse();
        }
      }
      table.push({ page: line.page, text: line.text });
      continue;
    }

    if (table.length > 0) flushTable();

    if (line.kind === 'heading') {
      const level = line.level ?? 1;
      const proseLen = prose.reduce((n, l) => n + l.text.length, 0);
      const merging = prose.length > 0 && proseLen < MIN_CHARS;
      if (merging) {
        // Tiny section: merge it with the next one instead of emitting a fragment.
        prose.push({ page: line.page, text: line.text });
      } else {
        flushProse();
      }
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
      // A merged chunk spans sibling sections, so it belongs to their shared parent.
      if (merging) prosePath = currentPath();
      stack.push({ level, text: line.text });
      if (prose.length === 0) prosePath = currentPath();
      continue;
    }

    if (prose.length === 0) prosePath = currentPath();
    prose.push({ page: line.page, text: line.text });
  }

  if (table.length > 0) flushTable();
  flushProse();
  return chunks;
}

/** Text that is embedded and keyword-indexed: the chunk plus where it sits in the document. */
export function contextualText(filename: string, chunk: Pick<Chunk, 'headingPath' | 'text'>): string {
  const head = chunk.headingPath ? `Document: ${filename}\nSection: ${chunk.headingPath}` : `Document: ${filename}`;
  return `${head}\n\n${chunk.text}`;
}
