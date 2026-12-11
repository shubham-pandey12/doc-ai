import type { ExtractedLine } from './extract.js';

/** Bump when chunking changes: stored documents are re-indexed automatically on startup. */
export const CHUNKER_VERSION = 8;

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
/**
 * A "table" this small is a layout row, not a table: two-column lines such as
 * "Company | City" / "Role | Dates" in CVs, letterheads, invoices and forms. It stays with the prose
 * around it, so a header line is never cut off from the text it introduces.
 */
const MIN_TABLE_LINES = 3;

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

/**
 * A table row too long for one chunk, split so every piece still names its row: continuation
 * pieces repeat the row's first cell ("Widget (continued) | … $499"), or a fee would lose its item.
 */
function splitRow(row: Line, maxLen: number): Line[] {
  const trimmed = row.text.trim();
  const label = trimmed.replace(/^\|/, '').split('|')[0]!.trim().slice(0, 80);
  const lead = trimmed.startsWith('|') ? '| ' : '';
  const prefix = label ? `${lead}${label} (continued) | ` : '';
  const parts = splitLongLine(row, Math.max(maxLen - prefix.length, maxLen / 2));
  return parts.map((p, i) => (i === 0 || !prefix ? p : { page: p.page, text: prefix + p.text }));
}

/** A markdown table separator line ("|---|:---:|"). */
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const contentLength = (text: string) => text.replace(/\s/g, '').length;

export function chunkDocument(lines: ExtractedLine[], { keepPagesSeparate = false } = {}): Chunk[] {
  const chunks: Chunk[] = [];
  const stack: { level: number; text: string }[] = [];

  let prose: Line[] = [];
  let prosePath = '';
  let table: Line[] = [];
  let pdfTableHeader: string | undefined;
  let page: number | undefined;
  let pageHeadings: Line[] = [];
  let firstChunkOnPage = 0;

  const currentPath = () => stack.map((h) => h.text).join(' › ');
  /**
   * Prose too short to stand as a chunk ("Refunds: no.") is never dropped: it is carried into the
   * next chunk (it precedes it), or into the last one at the end of the document.
   */
  let carry: Line[] = [];
  let carryPath = '';
  /** Carried prose that cannot join the chunk about to be emitted stands as its own small chunk. */
  const emitCarry = () => {
    if (carry.length === 0) return;
    const lines = carry;
    carry = [];
    chunks.push({
      idx: chunks.length,
      kind: 'prose',
      headingPath: carryPath,
      pageStart: Math.min(...lines.map((l) => l.page)),
      pageEnd: Math.max(...lines.map((l) => l.page)),
      text: lines.map((l) => l.text).join('\n').trim(),
    });
  };

  /** pageLines: the lines whose pages the chunk cites (a table's rows, not its repeated header). */
  const emit = (kind: Chunk['kind'], headingPath: string, body: Line[], pageLines: Line[] = body) => {
    const own = body.map((l) => l.text).join('\n').trim();
    if (!own) return;
    if (kind === 'prose' && !keepPagesSeparate && contentLength(own) < MIN_CONTENT_CHARS) {
      if (carry.length > 0 && carryPath !== headingPath) emitCarry();
      carryPath = headingPath;
      carry.push(...body.filter((l) => l.text.trim()));
      return;
    }
    // Carried prose joins a prose chunk of its own section (it precedes it); never a table, whose
    // first line must stay its header and whose pages are its rows' pages.
    if (carry.length > 0 && kind === 'prose' && carryPath === headingPath) {
      body = [...carry, ...body];
      pageLines = body;
      carry = [];
    } else emitCarry();
    const text = body.map((l) => l.text).join('\n').trim();
    chunks.push({
      idx: chunks.length,
      kind,
      headingPath,
      pageStart: Math.min(...pageLines.map((l) => l.page)),
      pageEnd: Math.max(...pageLines.map((l) => l.page)),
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
    if (!pdfTableHeader && table.length < MIN_TABLE_LINES) {
      if (prose.length === 0) prosePath = currentPath();
      prose.push(...table);
      table = [];
      return;
    }
    const [headerLine, ...otherLines] = table;
    const header = { page: headerLine!.page, text: pdfTableHeader ?? headerLine!.text };
    // A markdown separator stays under the header in every chunk (it marks the header row), never as a data row.
    if (!pdfTableHeader && otherLines[0] && TABLE_SEPARATOR.test(otherLines[0].text)) header.text += `\n${otherLines[0].text}`;
    const data = (pdfTableHeader ? table : otherLines).filter((r) => !TABLE_SEPARATOR.test(r.text));
    // A short prose line immediately above a table on the same page can be its caption.
    const last = prose[prose.length - 1];
    if (last && last.page === header.page && last.text.length <= 120 && /:$|table/i.test(last.text)) {
      prose.pop();
      header.text = `${last.text}\n${header.text}`;
    }
    flushProse();
    const rows = data.flatMap((r) => splitRow(r, TARGET_CHARS - Math.min(header.text.length, TARGET_CHARS / 2)));
    const path = currentPath();
    let group: Line[] = [];
    let len = header.text.length;
    for (const row of rows) {
      // Cite only the page holding the data rows, even if the table header came from an earlier page.
      if (group.length > 0 && (group[0]!.page !== row.page || len + row.text.length + 1 > TARGET_CHARS)) {
        emit('table', path, [header, ...group], group);
        group = [];
        len = header.text.length;
      }
      group.push(row);
      len += row.text.length + 1;
    }
    if (group.length > 0) emit('table', path, [header, ...group], group);
    table = [];
    pdfTableHeader = undefined;
  };

  const flushPage = () => {
    flushTable();
    flushProse();
    if (chunks.length === firstChunkOnPage && pageHeadings.length > 0) emit('prose', '', pageHeadings);
    pageHeadings = [];
    firstChunkOnPage = chunks.length;
  };

  for (const line of lines) {
    if (keepPagesSeparate && line.page !== page) {
      flushPage();
      page = line.page;
    }
    if (line.kind === 'table') {
      if (line.tableHeader !== undefined) {
        flushTable();
        pdfTableHeader = line.tableHeader;
      }
      // Whether this is a real table or a layout row is decided when the block ends.
      table.push({ page: line.page, text: line.text });
      continue;
    }

    if (table.length > 0) flushTable();

    if (line.kind === 'heading') {
      if (keepPagesSeparate) pageHeadings.push(line);
      const level = line.level ?? 1;
      const proseLen = prose.reduce((n, l) => n + l.text.length, 0);
      const merging = prose.length > 0 && proseLen < MIN_CHARS;
      if (merging) {
        // Tiny section: merge it with the next one instead of emitting a fragment. The chunk then
        // belongs to the shared parent, so each merged section keeps its own heading in the text
        // ("Education", "Fees", "Term") — otherwise that word would be lost from the index.
        const own = stack[stack.length - 1];
        if (own && prosePath === currentPath() && prose[0]!.text !== own.text) {
          prose.unshift({ page: prose[0]!.page, text: own.text });
        }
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

  flushPage();
  const last = chunks[chunks.length - 1];
  if (carry.length > 0 && last && last.kind === 'prose' && last.headingPath === carryPath) {
    last.text = `${last.text}\n${carry.map((l) => l.text).join('\n')}`.trim();
    last.pageEnd = Math.max(last.pageEnd, ...carry.map((l) => l.page));
    last.pageStart = Math.min(last.pageStart, ...carry.map((l) => l.page));
    carry = [];
  }
  emitCarry();
  // A very short document (one word, one line) is still searchable: one chunk with all of it.
  if (chunks.length === 0) {
    const all = lines.filter((l) => l.text.trim()).map((l) => ({ page: l.page, text: l.text }));
    if (all.length > 0) {
      chunks.push({
        idx: 0,
        kind: 'prose',
        headingPath: '',
        pageStart: Math.min(...all.map((l) => l.page)),
        pageEnd: Math.max(...all.map((l) => l.page)),
        text: all.map((l) => l.text).join('\n').slice(0, MAX_CHARS),
      });
    }
  }
  return chunks;
}

/** Text that is embedded and keyword-indexed: the chunk plus where it sits in the document. */
export function contextualText(filename: string, chunk: Pick<Chunk, 'headingPath' | 'text'>): string {
  const head = chunk.headingPath ? `Document: ${filename}\nSection: ${chunk.headingPath}` : `Document: ${filename}`;
  return `${head}\n\n${chunk.text}`;
}
