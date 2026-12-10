import type { ExtractedPage } from './extract.js';

export interface TextChunk {
  page: number;
  text: string;
}

const TARGET_CHUNK_SIZE = 800;
const OVERLAP_SIZE = 150;
const MIN_NON_WS_CHARS = 20;

function splitLongLine(line: string, maxLen: number): string[] {
  if (line.length <= maxLen) return [line];

  const parts: string[] = [];
  let remaining = line;

  while (remaining.length > maxLen) {
    const slice = remaining.slice(0, maxLen);
    // Prefer splitting at a sentence boundary, then at a space
    const sentenceEnd = Math.max(
      slice.lastIndexOf('. '),
      slice.lastIndexOf('? '),
      slice.lastIndexOf('! '),
    );
    let splitAt = sentenceEnd > maxLen * 0.4 ? sentenceEnd + 1 : slice.lastIndexOf(' ');
    if (splitAt <= 0) {
      splitAt = maxLen;
    }
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) parts.push(piece);
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}

function nonWhitespaceLength(text: string): number {
  return text.replace(/\s/g, '').length;
}

export function chunkPages(pages: ExtractedPage[]): TextChunk[] {
  const chunks: TextChunk[] = [];

  for (const { page, text } of pages) {
    const rawLines = text.split('\n');
    const lines: string[] = [];
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (trimmed.length > TARGET_CHUNK_SIZE) {
        lines.push(...splitLongLine(trimmed, TARGET_CHUNK_SIZE));
      } else {
        lines.push(trimmed);
      }
    }

    if (lines.length === 0) continue;

    // Identify table headers: first line containing " | " after a non-table line
    const tableHeaderForLine: (string | null)[] = new Array(lines.length).fill(null);
    let activeTableHeader: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.includes(' | ')) {
        if (activeTableHeader === null) {
          activeTableHeader = line;
        }
        tableHeaderForLine[i] = activeTableHeader;
      } else {
        activeTableHeader = null;
      }
    }

    let start = 0;
    while (start < lines.length) {
      const currentLines: string[] = [];
      let currentLen = 0;

      // If this chunk starts mid-table, prepend that table's header line
      const neededHeader = tableHeaderForLine[start];
      if (neededHeader && lines[start] !== neededHeader) {
        currentLines.push(neededHeader);
        currentLen = neededHeader.length;
      }

      let end = start;
      let addedFromLines = 0;

      while (end < lines.length) {
        const nextLine = lines[end]!;
        const addedLen = currentLines.length === 0 ? nextLine.length : nextLine.length + 1;
        if (addedFromLines > 0 && currentLen + addedLen > TARGET_CHUNK_SIZE) {
          break;
        }
        currentLines.push(nextLine);
        currentLen += addedLen;
        end++;
        addedFromLines++;
      }

      const chunkText = currentLines.join('\n').trim();
      if (nonWhitespaceLength(chunkText) >= MIN_NON_WS_CHARS) {
        chunks.push({ page, text: chunkText });
      }

      if (end >= lines.length) break;

      // Walk backwards from `end` to build ~OVERLAP_SIZE overlap from whole lines
      let overlapLen = 0;
      let nextStart = end;
      while (nextStart > start + 1) {
        const candidate = lines[nextStart - 1]!;
        const candidateLen = overlapLen === 0 ? candidate.length : candidate.length + 1;
        if (overlapLen > 0 && overlapLen + candidateLen > OVERLAP_SIZE) {
          break;
        }
        overlapLen += candidateLen;
        nextStart--;
        if (overlapLen >= OVERLAP_SIZE) break;
      }

      start = nextStart > start ? nextStart : end;
    }
  }

  return chunks;
}
