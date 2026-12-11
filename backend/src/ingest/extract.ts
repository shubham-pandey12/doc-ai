import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export type LineKind = 'heading' | 'table' | 'text';

export interface ExtractedLine {
  page: number;
  text: string;
  kind: LineKind;
  /** 1 = top-level heading. Only set for headings. */
  level?: number;
  /** On the first PDF data row of a table block. The header is context, even on later pages. */
  tableHeader?: string;
}

export interface ExtractedDocument {
  pageCount: number;
  lines: ExtractedLine[];
}

const NUMBERED_HEADING = /^((\d+(\.\d+)*\.?)|([IVXLC]+\.)|((section|article|chapter|part|schedule|annex|appendix)\s+[\w.]+[:.]?))\s+\S/i;
const PAGE_NUMBER_LINE = /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i;

function isAllCapsHeading(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, '');
  return letters.length >= 4 && text.length <= 60 && letters === letters.toUpperCase() && !/[.,;]$/.test(text);
}

function numberedDepth(text: string): number | null {
  const m = text.match(/^(\d+(?:\.\d+)*)\.?\s/);
  return m ? m[1]!.split('.').length : null;
}

/** Heading heuristics shared by PDF and text extraction. */
function looksLikeHeading(text: string, sizeRatio: number): boolean {
  if (text.length > 120 || text.includes(' | ') || /[,;]$/.test(text)) return false;
  if (/\.$/.test(text) && !NUMBERED_HEADING.test(text)) return false;
  if (sizeRatio >= 1.15 && text.length <= 100) return true;
  if (NUMBERED_HEADING.test(text) && text.length <= 80 && !/\.\s+\S+\s+\S+.*\./.test(text)) return true;
  return isAllCapsHeading(text);
}

// ---------- PDF ----------

export interface RawLine {
  page: number;
  text: string;
  fontSize: number;
  isTable: boolean;
  /** The line's gap-separated cells and where each starts (for two-column detection). */
  cells: PdfCell[];
  fontName?: string;
  nearPageBottom?: boolean;
  /** Right edge of the line's last item. */
  right: number;
}

interface PdfCell {
  text: string;
  x: number;
  right?: number;
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  charWidth: number;
  fontSize: number;
  fontName?: string;
}

function reconstructLines(rawItems: unknown[], page: number, bottomBandTop: number): RawLine[] {
  const items: PositionedItem[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== 'object' || raw === null || !('str' in raw) || !('transform' in raw)) continue;
    const item = raw as { str: string; transform: number[]; width?: number; fontName?: string };
    if (!item.str || !item.str.trim()) continue;
    const t = item.transform;
    const fontSize = Math.hypot(t[2] ?? 0, t[3] ?? 0) || Math.hypot(t[0] ?? 0, t[1] ?? 0) || 10;
    const width = item.width && item.width > 0 ? item.width : item.str.length * fontSize * 0.5;
    items.push({ str: item.str, x: t[4] ?? 0, y: t[5] ?? 0, width, charWidth: width / Math.max(item.str.length, 1), fontSize, fontName: item.fontName });
  }

  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: { y: number; items: PositionedItem[] }[] = [];
  for (const item of items) {
    const tolerance = Math.max(2, item.fontSize * 0.3);
    let group = groups.find((g) => Math.abs(g.y - item.y) <= tolerance);
    if (!group) {
      group = { y: item.y, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }
  groups.sort((a, b) => b.y - a.y);

  const lines: RawLine[] = [];
  for (const group of groups) {
    group.items.sort((a, b) => a.x - b.x);
    const cells: PdfCell[] = [];
    for (let i = 0; i < group.items.length; i++) {
      const curr = group.items[i]!;
      const piece = curr.str.trim();
      const cell = cells[cells.length - 1];
      if (!cell) {
        cells.push({ text: piece, x: curr.x, right: curr.x + curr.width });
        continue;
      }
      const prev = group.items[i - 1]!;
      const gap = curr.x - (prev.x + prev.width);
      // A wide horizontal gap separates table cells (or page columns): a new cell.
      if (gap > ((prev.charWidth + curr.charWidth) / 2) * 2) {
        cells.push({ text: piece, x: curr.x, right: curr.x + curr.width });
      } else {
        cell.text += (gap > 0.5 || /\s$/.test(prev.str) ? ' ' : '') + piece;
        cell.right = Math.max(cell.right ?? cell.x, curr.x + curr.width);
      }
    }
    for (const c of cells) c.text = c.text.replace(/\s{2,}/g, ' ').trim();
    const kept = cells.filter((c) => c.text);
    // Rows are kept together as "a | b | c".
    const text = kept.map((c) => c.text).join(' | ');
    if (text) {
      const last = group.items[group.items.length - 1]!;
      lines.push({
        page,
        text,
        fontSize: Math.max(...group.items.map((i) => i.fontSize)),
        fontName: group.items[0]!.fontName,
        nearPageBottom: group.y <= bottomBandTop,
        isTable: kept.length >= 2,
        cells: kept,
        right: last.x + last.width,
      });
    }
  }
  return lines;
}

/**
 * A page laid out in two text columns: most lines split into exactly two cells at the same x,
 * near the middle, and the left cells are prose (long), not a key/value table's short labels.
 * Read left column then right column, instead of zipping both into fake "a | b" table rows.
 */
export function splitTwoColumns(lines: RawLine[]): RawLine[] {
  const two = lines.filter((l) => l.cells.length === 2);
  if (lines.length < 8 || two.length < lines.length * 0.5) return lines;
  const width = Math.max(...lines.map((l) => l.right)) - Math.min(...lines.map((l) => l.cells[0]!.x));
  const left = Math.min(...lines.map((l) => l.cells[0]!.x));
  const splits = two.map((l) => l.cells[1]!.x).sort((a, b) => a - b);
  const split = splits[Math.floor(splits.length / 2)]!;
  const aligned = splits.filter((x) => Math.abs(x - split) <= width * 0.03).length;
  const middle = (split - left) / width;
  // Both sides must be prose: a table ("Description | Amount") has a long left cell too, but its
  // right cells are short figures, and splitting it would separate every amount from its item.
  const avg = (i: number) => two.reduce((n, l) => n + l.cells[i]!.text.length, 0) / two.length;
  const figures = two.filter((l) => /^[\s$€£¥₹%.,()\d-]+$/.test(l.cells[1]!.text)).length;
  if (aligned < two.length * 0.8 || middle < 0.35 || middle > 0.65 || avg(0) < 25 || avg(1) < 25 || figures > two.length * 0.2) {
    return lines;
  }

  const leftCol: RawLine[] = [];
  const rightCol: RawLine[] = [];
  const asLine = (l: RawLine, c: { text: string; x: number }): RawLine => ({ ...l, text: c.text, isTable: false, cells: [c] });
  for (const l of lines) {
    if (l.cells.length === 2 && Math.abs(l.cells[1]!.x - split) <= width * 0.03) {
      leftCol.push(asLine(l, l.cells[0]!));
      rightCol.push(asLine(l, l.cells[1]!));
    } else if (l.cells.length === 1 && l.cells[0]!.x >= split - width * 0.03) {
      rightCol.push(l);
    } else {
      leftCol.push(l);
    }
  }
  return [...leftCol, ...rightCol];
}

/** A footer's page counter ("Acme Corp · Page 3 of 10") varies; the rest of the line must match exactly. */
const PAGE_COUNTER =
  /\s*(?:[-–—|·•,]\s*(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?|page\s*\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*(?:of|\/)\s*\d+)\s*$/i;

/**
 * Lines repeated at the top/bottom of most pages are running headers/footers, not content.
 * They must match exactly (digits included, so "Revenue 2023" and "Revenue 2024" stay), apart
 * from a trailing page counter. Table rows are never removed: a header row repeated on each page
 * belongs to its table.
 */
export function stripHeadersAndFooters(pages: RawLine[][]): RawLine[][] {
  if (pages.length < 3) {
    return pages.map((lines) => lines.filter((l) => !PAGE_NUMBER_LINE.test(l.text)));
  }
  const norm = (t: string) => t.toLowerCase().replace(PAGE_COUNTER, '').replace(/\s+/g, ' ').trim();
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, 2), ...lines.slice(-2)].filter((l) => !l.isTable).map((l) => norm(l.text)));
    for (const key of edges) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const repeated = new Set([...counts].filter(([, n]) => n >= Math.ceil(pages.length * 0.5)).map(([k]) => k));

  return pages.map((lines) =>
    lines.filter((l, i) => {
      if (PAGE_NUMBER_LINE.test(l.text)) return false;
      const atEdge = i < 2 || i >= lines.length - 2;
      return !(atEdge && !l.isTable && norm(l.text) && repeated.has(norm(l.text)));
    }),
  );
}

interface PdfTable {
  header: RawLine;
  examples: RawLine[];
  firstPageRow?: RawLine;
}

const normalizeHeader = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const numericCell = (text: string) => /\d/.test(text) && /^[\s\d,.%$€£¥₹()+−-]+$/.test(text);
const missingCell = (text: string) => /^(?:n\s*\/?\s*a\.?|not applicable|nil|null|[-–—−]+)$/i.test(text);
const continuationLabel = /\b(?:continued|cont\.)\)?\s*$/i;

/** Place a data row under the original columns, leaving empty cells in their original slots. */
function alignTableRow(row: RawLine, table: PdfTable): string[] | null {
  const result = Array<string>(table.header.cells.length).fill('');
  let next = 0;
  for (const cell of row.cells) {
    let best = -1;
    let distance = 11;
    for (let col = next; col < result.length; col++) {
      for (const example of [table.header, ...table.examples]) {
        const anchor = example.cells[col]!;
        const left = Math.abs(cell.x - anchor.x);
        const right = cell.right !== undefined && anchor.right !== undefined ? Math.abs(cell.right - anchor.right) : Infinity;
        if (Math.min(left, right) < distance) {
          best = col;
          distance = Math.min(left, right);
        }
      }
    }
    if (best < 0) return null;
    result[best] = cell.text;
    next = best + 1;
  }
  return result;
}

function continuesTable(rows: RawLine[], table: PdfTable, explicit: boolean): boolean {
  const first = rows[0]!;
  if (!explicit && first.fontName && first.fontName === table.header.fontName && table.examples.length > 0 &&
      table.examples.every((row) => row.fontName !== first.fontName)) return false;
  const cells = alignTableRow(first, table);
  if (!cells || !rows.slice(1).every((row) => alignTableRow(row, table))) return false;
  if (explicit) return true;

  // Aligned columns alone are ambiguous. Look for a numeric column, an identifier, or a value
  // already observed in the same column of the previous page's data rows.
  let matchesData = false;
  for (const [col, cell] of cells.entries()) {
    if (!cell) continue;
    const values = table.examples.map((row) => row.cells[col]!.text).filter((value) => !missingCell(value));
    if (values.length === 0) continue;
    if (values.every(numericCell)) {
      if (!numericCell(cell) && !missingCell(cell)) return false;
      matchesData = true;
    } else if ((/\d/.test(cell) && values.some((value) =>
      normalizeHeader(value).replace(/\d+/g, '#') === normalizeHeader(cell).replace(/\d+/g, '#'))) ||
        values.filter((value) => normalizeHeader(value) === normalizeHeader(cell)).length >= 2) {
      matchesData = true;
    }
  }
  return matchesData;
}

function pdfTableRows(pages: RawLine[][]): Map<RawLine, ExtractedLine | null> {
  const result = new Map<RawLine, ExtractedLine | null>();
  const recordRows = (table: PdfTable, rows: RawLine[]) => {
    for (const [i, row] of rows.entries()) {
      result.set(row, {
        page: row.page,
        kind: 'table',
        text: alignTableRow(row, table)?.join(' | ') ?? row.text,
        ...(i === 0 ? { tableHeader: table.header.text } : {}),
      });
    }
  };
  let previous: { table: PdfTable; reachedPageBottom: boolean } | undefined;
  let previousPageLead: string | undefined;
  for (const lines of pages) {
    const fromPreviousPage = previous;
    const priorLead = previousPageLead;
    previousPageLead = lines[0]?.isTable ? undefined : lines[0]?.text;
    previous = undefined;
    for (let start = 0; start < lines.length;) {
      if (!lines[start]!.isTable) {
        start++;
        continue;
      }
      let end = start + 1;
      while (end < lines.length && lines[end]!.isTable) end++;
      const block = lines.slice(start, end);
      const first = block[0]!;
      const explicit = start === 1 && continuationLabel.test(lines[0]!.text);
      const atTop = start === 0 || explicit || (start === 1 && previousPageLead === priorLead);
      const candidate = atTop ? fromPreviousPage?.table : undefined;
      const repeated = candidate && normalizeHeader(first.text) === normalizeHeader(candidate.header.text);
      const inherited = candidate && !repeated && (explicit || fromPreviousPage?.reachedPageBottom) &&
        continuesTable(block, candidate, explicit) ? candidate : undefined;
      const reachedPageBottom = block.at(-1)?.nearPageBottom === true;
      if (inherited || repeated || block.length >= 3) {
        const rows = inherited ? block : block.slice(1);
        const table = inherited ?? {
          header: first,
          examples: rows.filter((row) => row.cells.length === first.cells.length).slice(0, 4),
        };
        if ((inherited || repeated) && candidate?.firstPageRow) {
          result.set(candidate.header, null);
          recordRows(candidate, [candidate.firstPageRow]);
          delete candidate.firstPageRow;
        }
        if (rows.length > 0) {
          if (!inherited) result.set(first, null);
          recordRows(table, rows);
        }
        if (end === lines.length) previous = { table, reachedPageBottom };
      } else if (end === lines.length && block.length === 2 && first.cells.length === block[1]!.cells.length) {
        // A table can start with just one row at the bottom of a page. Treat these as layout
        // lines unless the next page supplies evidence that the table continues.
        const row = block[1]!;
        previous = { table: { header: first, examples: [row], firstPageRow: row }, reachedPageBottom };
      }
      start = end;
    }
  }
  return result;
}

function classifyPdfLines(pages: RawLine[][]): ExtractedLine[] {
  const all = pages.flat();
  const rows = pdfTableRows(pages);
  // Body font size = the size carrying the most characters.
  const weight = new Map<number, number>();
  for (const l of all) {
    const size = Math.round(l.fontSize * 2) / 2;
    weight.set(size, (weight.get(size) ?? 0) + l.text.length);
  }
  const bodySize = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;

  const headingSizes = [
    ...new Set(
      all
        .filter((l) => !l.isTable && l.fontSize / bodySize >= 1.15 && l.text.length <= 100)
        .map((l) => Math.round(l.fontSize * 2) / 2),
    ),
  ].sort((a, b) => b - a);

  return all.flatMap((l): ExtractedLine[] => {
    const row = rows.get(l);
    if (row === null) return [];
    if (row) return [row];
    if (l.isTable) return [{ page: l.page, text: l.text, kind: 'table' }];
    const ratio = l.fontSize / bodySize;
    if (looksLikeHeading(l.text, ratio)) {
      // Larger fonts rank higher; numbering ("2.3") nests below the font-size level it appears at.
      const depth = numberedDepth(l.text) ?? 1;
      const sizeRank = headingSizes.indexOf(Math.round(l.fontSize * 2) / 2);
      const level = (sizeRank >= 0 ? sizeRank + 1 : headingSizes.length + 1) + (depth - 1);
      return [{ page: l.page, text: l.text, kind: 'heading', level }];
    }
    return [{ page: l.page, text: l.text, kind: 'text' }];
  });
}

async function extractPdf(filePath: string): Promise<ExtractedDocument> {
  const data = new Uint8Array(await fs.promises.readFile(filePath));
  let loadingTask;
  let pdf;
  try {
    loadingTask = getDocument({ data, useSystemFonts: true, disableFontFace: true, verbosity: 0 });
    pdf = await loadingTask.promise;
  } catch {
    throw new UserFacingError('Could not read this PDF. It may be corrupt or password-protected.');
  }

  try {
    const pages: RawLine[][] = [];
    let totalChars = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const bottom = page.view[1]!;
      const bottomBandTop = bottom + (page.view[3]! - bottom) * 0.18;
      const lines = splitTwoColumns(reconstructLines(content.items, n, bottomBandTop));
      totalChars += lines.reduce((sum, l) => sum + l.text.replace(/\s/g, '').length, 0);
      pages.push(lines);
      page.cleanup();
    }

    // Scanned: (almost) no text at all. A short real PDF (a one-line note, a cover letter) is fine.
    if (pdf.numPages === 0 || totalChars < 3 * pdf.numPages) {
      throw new UserFacingError('This looks like a scanned PDF with no text layer. OCR is not supported yet.');
    }

    return { pageCount: pdf.numPages, lines: classifyPdfLines(stripHeadersAndFooters(pages)) };
  } catch (err) {
    if (err instanceof UserFacingError) throw err;
    throw new UserFacingError('Could not read this PDF.');
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

// ---------- TXT / Markdown ----------

const MD_TABLE_SEPARATOR = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;

async function extractText(filePath: string): Promise<ExtractedDocument> {
  const raw = (await fs.promises.readFile(filePath, 'utf8')).replace(/\r\n?/g, '\n');
  // Form feeds mark page breaks in exported text files.
  const pageTexts = raw.split('\f');
  const lines: ExtractedLine[] = [];

  pageTexts.forEach((pageText, i) => {
    const page = i + 1;
    for (const rawLine of pageText.split('\n')) {
      const text = rawLine.trim();
      if (!text || MD_TABLE_SEPARATOR.test(text)) continue;

      const md = text.match(/^(#{1,6})\s+(.*)$/);
      if (md) {
        lines.push({ page, text: md[2]!.trim(), kind: 'heading', level: md[1]!.length });
      } else if (/^\|.*\|$/.test(text) || (text.match(/\t/g)?.length ?? 0) >= 1) {
        const cells = text.replace(/^\||\|$/g, '').split(/\||\t/).map((c) => c.trim());
        lines.push({ page, text: cells.join(' | '), kind: 'table' });
      } else if (looksLikeHeading(text, 1)) {
        lines.push({ page, text, kind: 'heading', level: numberedDepth(text) ?? 1 });
      } else {
        lines.push({ page, text, kind: 'text' });
      }
    }
  });

  if (lines.length === 0) {
    throw new UserFacingError('This file contains no readable text.');
  }
  return { pageCount: pageTexts.length, lines };
}

export async function extractDocument(filePath: string, ext: '.pdf' | '.txt'): Promise<ExtractedDocument> {
  try {
    await fs.promises.access(filePath, fs.constants.R_OK);
  } catch {
    // Permanent, not transient: retrying cannot bring the file back.
    throw new UserFacingError('The original file could not be found. Please upload it again.');
  }
  return ext === '.pdf' ? extractPdf(filePath) : extractText(filePath);
}
