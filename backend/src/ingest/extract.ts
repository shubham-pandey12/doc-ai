import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface ExtractedPage {
  page: number;
  text: string;
}

export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  charWidth: number;
}

const LINE_Y_TOLERANCE = 3;

function reconstructPageText(rawItems: unknown[]): string {
  const items: PositionedItem[] = [];

  for (const raw of rawItems) {
    if (typeof raw !== 'object' || raw === null || !('str' in raw) || !('transform' in raw)) {
      continue;
    }
    const item = raw as { str: string; transform: number[]; width?: number };
    const text = item.str;
    if (!text || text.trim().length === 0) continue;

    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const fontSize = Math.hypot(item.transform[0] ?? 0, item.transform[1] ?? 0) || 10;
    const width = typeof item.width === 'number' && item.width > 0 ? item.width : text.length * fontSize * 0.5;
    const charWidth = width / Math.max(text.length, 1);

    items.push({ str: text, x, y, width, charWidth });
  }

  if (items.length === 0) return '';

  // Sort top-to-bottom (descending y) to cluster into lines
  items.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: { y: number; items: PositionedItem[] }[] = [];
  for (const item of items) {
    let matchedLine = lines.find((line) => Math.abs(line.y - item.y) <= LINE_Y_TOLERANCE);
    if (!matchedLine) {
      matchedLine = { y: item.y, items: [] };
      lines.push(matchedLine);
    }
    matchedLine.items.push(item);
  }

  // Ensure lines are ordered top-to-bottom
  lines.sort((a, b) => b.y - a.y);

  const formattedLines: string[] = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);

    let lineText = '';
    for (let i = 0; i < line.items.length; i++) {
      const curr = line.items[i]!;
      const currText = curr.str.trim();
      if (!currText) continue;

      if (i === 0 || !lineText) {
        lineText = currText;
        continue;
      }

      const prev = line.items[i - 1]!;
      const gap = curr.x - (prev.x + prev.width);
      const avgCharWidth = (prev.charWidth + curr.charWidth) / 2;

      if (gap > avgCharWidth * 2) {
        lineText += ' | ' + currText;
      } else {
        lineText += ' ' + currText;
      }
    }

    const collapsed = lineText.replace(/ {2,}/g, ' ').trim();
    if (collapsed) {
      formattedLines.push(collapsed);
    }
  }

  return formattedLines.join('\n');
}

export async function extractDocument(
  filePath: string,
  ext: '.pdf' | '.txt',
): Promise<{ pages: ExtractedPage[] }> {
  if (ext === '.txt') {
    const raw = await fs.promises.readFile(filePath, 'utf8');
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return { pages: [{ page: 1, text: normalized }] };
  }

  const buffer = await fs.promises.readFile(filePath);
  const data = new Uint8Array(buffer);

  let loadingTask;
  let pdf;
  try {
    loadingTask = getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    pdf = await loadingTask.promise;
  } catch {
    throw new UserFacingError('Could not read this PDF.');
  }

  try {
    const pages: ExtractedPage[] = [];
    let totalChars = 0;

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const text = reconstructPageText(content.items);
      totalChars += text.replace(/\s/g, '').length;
      pages.push({ page: pageNum, text });
    }

    if (pdf.numPages === 0 || totalChars / pdf.numPages < 20) {
      throw new UserFacingError(
        'This looks like a scanned PDF with no text layer. OCR is not supported yet.',
      );
    }

    return { pages };
  } catch (err) {
    if (err instanceof UserFacingError) throw err;
    throw new UserFacingError('Could not read this PDF.');
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
