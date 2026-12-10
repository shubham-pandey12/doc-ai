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

interface RawLine {
  page: number;
  text: string;
  fontSize: number;
  isTable: boolean;
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  charWidth: number;
  fontSize: number;
}

function reconstructLines(rawItems: unknown[], page: number): RawLine[] {
  const items: PositionedItem[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== 'object' || raw === null || !('str' in raw) || !('transform' in raw)) continue;
    const item = raw as { str: string; transform: number[]; width?: number };
    if (!item.str || !item.str.trim()) continue;
    const t = item.transform;
    const fontSize = Math.hypot(t[2] ?? 0, t[3] ?? 0) || Math.hypot(t[0] ?? 0, t[1] ?? 0) || 10;
    const width = item.width && item.width > 0 ? item.width : item.str.length * fontSize * 0.5;
    items.push({ str: item.str, x: t[4] ?? 0, y: t[5] ?? 0, width, charWidth: width / Math.max(item.str.length, 1), fontSize });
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
    let text = '';
    let cells = 1;
    for (let i = 0; i < group.items.length; i++) {
      const curr = group.items[i]!;
      const piece = curr.str.trim();
      if (!text) {
        text = piece;
        continue;
      }
      const prev = group.items[i - 1]!;
      const gap = curr.x - (prev.x + prev.width);
      // A wide horizontal gap separates table cells; keep rows together as "a | b | c".
      if (gap > ((prev.charWidth + curr.charWidth) / 2) * 2) {
        text += ' | ' + piece;
        cells++;
      } else {
        text += (gap > 0.5 || /\s$/.test(prev.str) ? ' ' : '') + piece;
      }
    }
    text = text.replace(/\s{2,}/g, ' ').trim();
    if (text) {
      lines.push({
        page,
        text,
        fontSize: Math.max(...group.items.map((i) => i.fontSize)),
        isTable: cells >= 2,
      });
    }
  }
  return lines;
}

/** Lines repeated at the top/bottom of most pages are running headers/footers, not content. */
function stripHeadersAndFooters(pages: RawLine[][]): RawLine[][] {
  if (pages.length < 3) {
    return pages.map((lines) => lines.filter((l) => !PAGE_NUMBER_LINE.test(l.text)));
  }
  const norm = (t: string) => t.toLowerCase().replace(/\d+/g, '#').trim();
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map((l) => norm(l.text)));
    for (const key of edges) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const repeated = new Set([...counts].filter(([, n]) => n >= Math.ceil(pages.length * 0.5)).map(([k]) => k));

  return pages.map((lines) =>
    lines.filter((l, i) => {
      if (PAGE_NUMBER_LINE.test(l.text)) return false;
      const atEdge = i < 2 || i >= lines.length - 2;
      return !(atEdge && repeated.has(norm(l.text)));
    }),
  );
}

function classifyPdfLines(pages: RawLine[][]): ExtractedLine[] {
  const all = pages.flat();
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

  return all.map((l) => {
    if (l.isTable) return { page: l.page, text: l.text, kind: 'table' as const };
    const ratio = l.fontSize / bodySize;
    if (looksLikeHeading(l.text, ratio)) {
      // Larger fonts rank higher; numbering ("2.3") nests below the font-size level it appears at.
      const depth = numberedDepth(l.text) ?? 1;
      const sizeRank = headingSizes.indexOf(Math.round(l.fontSize * 2) / 2);
      const level = (sizeRank >= 0 ? sizeRank + 1 : headingSizes.length + 1) + (depth - 1);
      return { page: l.page, text: l.text, kind: 'heading' as const, level };
    }
    return { page: l.page, text: l.text, kind: 'text' as const };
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
      const lines = reconstructLines(content.items, n);
      totalChars += lines.reduce((sum, l) => sum + l.text.replace(/\s/g, '').length, 0);
      pages.push(lines);
      page.cleanup();
    }

    if (pdf.numPages === 0 || totalChars / pdf.numPages < 20) {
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
