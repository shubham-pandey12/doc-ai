import { db } from '../db.js';

export interface CitationSource {
  n: number;
  documentId: string;
  filename: string;
  page: number | null;
  pageEnd?: number | null;
  section?: string;
  excerpt: string | null;
  kind?: 'prose' | 'table';
  deleted?: boolean;
  /** The document was replaced by a newer version after this answer. */
  outdated?: boolean;
}

export interface StoredCitationsPayload {
  sources: CitationSource[];
  notFound: boolean;
  general?: boolean;
  route?: 'reply' | 'revise' | 'search' | 'meta' | 'agent';
  closestMatches?: CitationSource[];
  /** Filenames included in a saved library overview. */
  libraryFilenames?: string[];
  /** Suggested next questions; written from the cited documents, so removed when one is replaced. */
  followUps?: string[];
}

export function parseCitationsJson(raw: string | null): StoredCitationsPayload {
  if (!raw) {
    return { sources: [], notFound: false };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCitationsPayload> | CitationSource[];
    if (Array.isArray(parsed)) {
      return { sources: parsed, notFound: false };
    }
    return {
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      notFound: Boolean(parsed.notFound),
      general: parsed.general === true,
      route: parsed.route === 'reply' || parsed.route === 'revise' || parsed.route === 'search' || parsed.route === 'meta'
        ? parsed.route : undefined,
      closestMatches: Array.isArray(parsed.closestMatches) ? parsed.closestMatches : undefined,
      libraryFilenames: Array.isArray(parsed.libraryFilenames) ? parsed.libraryFilenames : undefined,
      followUps: Array.isArray(parsed.followUps) ? parsed.followUps.filter((q): q is string => typeof q === 'string') : undefined,
    };
  } catch {
    return { sources: [], notFound: false };
  }
}

/**
 * Remove answers citing deleted versions and saved overviews listing the deleted filename,
 * together with their questions. Remove closest passages from otherwise unrelated answers.
 * Returns the number of messages removed.
 */
export function purgeDocumentFromHistory(userId: string, documentIds: Set<string>, filename?: string): number {
  const matches = (source: CitationSource) =>
    documentIds.has(source.documentId) || (source.outdated === true && source.filename === filename);
  const rows = db
    .prepare(
      `SELECT id, content, citations_json, created_at, reply_to FROM messages
       WHERE user_id = ? AND role = 'assistant' AND citations_json IS NOT NULL`,
    )
    .all(userId) as unknown as { id: string; content: string; citations_json: string; created_at: number; reply_to: string | null }[];
  const deleteMessage = db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?');
  const deleteQuestion = db.prepare("DELETE FROM messages WHERE id = ? AND user_id = ? AND role = 'user'");
  // Answers saved before reply_to existed: their question was saved 1 ms earlier (see answerTurn).
  const deleteLegacyQuestion = db.prepare(
    "DELETE FROM messages WHERE user_id = ? AND role = 'user' AND created_at = ?",
  );
  const update = db.prepare('UPDATE messages SET citations_json = ? WHERE id = ? AND user_id = ?');
  let removed = 0;
  for (const row of rows) {
    const payload = parseCitationsJson(row.citations_json);
    // Older library overviews didn't store their filenames separately. Recognize their original format.
    const isLegacyLibraryOverview = !payload.libraryFilenames && payload.sources.length === 0 &&
      /^You have \d+ documents? \(\d+ ready to search\):\n\n/.test(row.content);
    const libraryEntry = filename !== undefined && (
      payload.libraryFilenames?.includes(filename) || (isLegacyLibraryOverview &&
        (row.content.includes(`\n- **${filename}** — `) || row.content.includes(`\n- **${filename}** (`)))
    );
    if (payload.sources.some(matches) || libraryEntry) {
      deleteMessage.run(row.id, userId);
      const q = row.reply_to ? deleteQuestion.run(row.reply_to, userId) : deleteLegacyQuestion.run(userId, row.created_at - 1);
      removed += 1 + Number(q.changes);
      continue;
    }
    const closest = payload.closestMatches?.filter((s) => !matches(s));
    if (closest && closest.length !== payload.closestMatches!.length) {
      update.run(JSON.stringify({ ...payload, closestMatches: closest.length > 0 ? closest : undefined }), row.id, userId);
    }
  }
  return removed;
}

/** A replaced document: its excerpts in earlier answers are removed and the citations marked outdated. */
export function scrubDocumentCitations(userId: string, documentId: string): void {
  const rows = db
    .prepare(
      `SELECT id, citations_json
       FROM messages
       WHERE user_id = ? AND citations_json IS NOT NULL`,
    )
    .all(userId) as unknown as { id: string; citations_json: string }[];

  const updateStmt = db.prepare(
    'UPDATE messages SET citations_json = ? WHERE id = ? AND user_id = ?',
  );

  for (const row of rows) {
    const payload = parseCitationsJson(row.citations_json);
    let changed = false;

    const scrubList = (list: CitationSource[] | undefined) => {
      if (!list) return;
      for (const item of list) {
        if (item.documentId === documentId) {
          item.excerpt = null;
          item.outdated = true;
          changed = true;
        }
      }
    };

    scrubList(payload.sources);
    scrubList(payload.closestMatches);
    if (changed && payload.followUps && payload.sources.some((s) => s.documentId === documentId)) delete payload.followUps;

    if (changed) {
      updateStmt.run(JSON.stringify(payload), row.id, userId);
    }
  }
}
