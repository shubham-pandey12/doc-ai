import { db } from '../db.js';

export interface CitationSource {
  n: number;
  documentId: string;
  filename: string;
  page: number | null;
  pageEnd?: number | null;
  section?: string;
  excerpt: string | null;
  deleted?: boolean;
  score?: number;
}

export interface StoredCitationsPayload {
  sources: CitationSource[];
  notFound: boolean;
  closestMatches?: CitationSource[];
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
      closestMatches: Array.isArray(parsed.closestMatches) ? parsed.closestMatches : undefined,
    };
  } catch {
    return { sources: [], notFound: false };
  }
}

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
          item.deleted = true;
          changed = true;
        }
      }
    };

    scrubList(payload.sources);
    scrubList(payload.closestMatches);

    if (changed) {
      updateStmt.run(JSON.stringify(payload), row.id, userId);
    }
  }
}
