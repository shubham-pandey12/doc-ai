import { db } from '../db.js';
import { streamText } from '../llm.js';
import type { CitationSource } from './citations.js';

/**
 * Suggested next questions for an answer, written from the documents the answer cited: the passages
 * it used plus the other section headings of those documents, so a suggestion can lead to a related
 * part of the same document. Best effort: any failure gives no suggestions, never a failed answer.
 */

const MAX_SUGGESTIONS = 3;
const MAX_HEADINGS = 40;
const EXCERPT_CHARS = 700;
const TIMEOUT_MS = 10_000;

const SYSTEM = `You suggest follow-up questions for a document Q&A chat.
Write questions the user could ask next that the given documents can answer: about related details, conditions, exceptions, or other sections listed.
Rules:
- Only topics present in the passages or section headings. Never invent facts, names or numbers.
- Do not repeat or rephrase the question already asked, or ask what the answer already says.
- Each question short (under 15 words), natural, self-contained, ending with "?". Do not name the file.
Reply with only a JSON array of ${MAX_SUGGESTIONS} strings, e.g. ["…?", "…?", "…?"].`;

const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function sectionHeadings(userId: string, documentIds: string[]): string[] {
  if (documentIds.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT heading_path FROM chunks
       WHERE user_id = ? AND heading_path != '' AND document_id IN (${documentIds.map(() => '?').join(',')})
       LIMIT ${MAX_HEADINGS}`,
    )
    .all(userId, ...documentIds) as { heading_path: string }[];
  return rows.map((r) => r.heading_path);
}

export function parseFollowUps(text: string, question: string): string[] {
  const json = /\[[\s\S]*\]/.exec(text)?.[0];
  if (!json) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: readonly unknown[] = parsed;
  const norm = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const seen = new Set([norm(question)]);
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const q = item.replace(/\s+/g, ' ').trim();
    if (q.length < 8 || q.length > 140 || !q.endsWith('?') || seen.has(norm(q))) continue;
    seen.add(norm(q));
    out.push(q);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

export async function suggestFollowUps(
  userId: string,
  question: string,
  answer: string,
  sources: CitationSource[],
  signal?: AbortSignal,
): Promise<string[]> {
  const cited = sources.filter((source): source is CitationSource & { excerpt: string } =>
    Boolean(source.excerpt) && !source.deleted,
  );
  if (cited.length === 0) return [];
  const headings = sectionHeadings(userId, [...new Set(cited.map((s) => s.documentId))]);
  const prompt = [
    `<question>${escape(question)}</question>`,
    `<answer>${escape(answer.slice(0, 2000))}</answer>`,
    '<passages>',
    ...cited.map((s) => `<passage section="${escape(s.section ?? '')}">\n${escape(s.excerpt.slice(0, EXCERPT_CHARS))}\n</passage>`),
    '</passages>',
    `<section_headings>\n${headings.map(escape).join('\n')}\n</section_headings>`,
    '<followups_request/>',
  ].join('\n');

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    let text = '';
    for await (const delta of streamText({
      userId,
      system: SYSTEM,
      prompt,
      maxTokens: 300,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      budget: { remaining: 2 },
    })) {
      text += delta;
    }
    return parseFollowUps(text, question);
  } catch {
    return [];
  }
}
