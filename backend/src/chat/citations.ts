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
  /** Filenames mentioned in saved answers. */
  libraryFilenames?: string[];
}

export function parseCitationsJson(raw: string | null): StoredCitationsPayload {
  if (!raw) {
    return { sources: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCitationsPayload> | null;
    return {
      sources: Array.isArray(parsed?.sources) ? parsed.sources : [],
      libraryFilenames: Array.isArray(parsed?.libraryFilenames) ? parsed.libraryFilenames : undefined,
    };
  } catch {
    return { sources: [] };
  }
}

/**
 * Remove answers citing deleted versions and saved overviews listing the deleted filename,
 * together with their questions.
 * Returns the number of messages removed.
 */
export function purgeDocumentFromHistory(userId: string, documentIds: Set<string>, filename?: string): number {
  const matches = (source: CitationSource) =>
    documentIds.has(source.documentId) || (source.outdated === true && source.filename === filename);
  const rows = db
    .prepare(
      `SELECT id, citations_json, reply_to FROM messages
       WHERE user_id = ? AND role = 'assistant' AND citations_json IS NOT NULL`,
    )
    .all(userId) as unknown as { id: string; citations_json: string; reply_to: string | null }[];
  const deleteMessage = db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?');
  const deleteQuestion = db.prepare("DELETE FROM messages WHERE id = ? AND user_id = ? AND role = 'user'");
  let removed = 0;
  for (const row of rows) {
    const payload = parseCitationsJson(row.citations_json);
    const libraryEntry = filename !== undefined && payload.libraryFilenames?.includes(filename);
    if (payload.sources.some(matches) || libraryEntry) {
      deleteMessage.run(row.id, userId);
      removed++;
      if (row.reply_to) removed += Number(deleteQuestion.run(row.reply_to, userId).changes);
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

    for (const source of payload.sources) {
      if (source.documentId === documentId) {
        source.excerpt = null;
        source.outdated = true;
        changed = true;
      }
    }

    if (changed) {
      updateStmt.run(JSON.stringify(payload), row.id, userId);
    }
  }
}
