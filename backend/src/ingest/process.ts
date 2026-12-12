import path from 'node:path';
import { scrubDocumentCitations } from '../chat/citations.js';
import { EMBED_SPACE, checkpointAfterDelete, db, queueStoredFileDeletion, removeStoredFile, withTransaction } from '../db.js';
import { CHUNKER_VERSION, chunkDocument, contextualText } from './chunk.js';
import { clearQueryCache, embedTexts } from './embed.js';
import { UserFacingError, extractDocument } from './extract.js';
import { logger } from '../logger.js';

interface DocumentRow {
  id: string;
  user_id: string;
  filename: string;
  stored_path: string;
  replaces_id: string | null;
}

/**
 * The job still belongs to this run: the document exists, is processing, and was not re-claimed
 * by another run (attempts is the claim number). A run whose job was reaped as stale and claimed
 * again must not write: two runs would insert the chunks twice.
 */
const ownsJob = (docId: string, attempt: number) =>
  Boolean(db.prepare("SELECT 1 FROM documents WHERE id = ? AND status = 'processing' AND attempts = ?").get(docId, attempt));

/** Thrown when the job was taken over or the document deleted while this run was working. */
export class JobLostError extends Error {}

const toBlob = (vec: Float32Array) => new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);

/**
 * Vectors from this document's current index, by embedded text. Re-indexing (a chunker upgrade, a
 * resumed job) only embeds chunks whose text changed. Scoped to the one document, so nothing
 * outlives it when it is deleted.
 */
function previousVectors(docId: string, filename: string): Map<string, Float32Array> {
  const rows = db
    .prepare(
      `SELECT c.id, c.heading_path, c.text FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.document_id = ? AND d.embed_space = ?`,
    )
    .all(docId, EMBED_SPACE) as { id: number; heading_path: string; text: string }[];
  const out = new Map<string, Float32Array>();
  if (rows.length === 0) return out;
  const vecs = db
    .prepare(`SELECT rowid, embedding FROM chunks_vec WHERE rowid IN (${rows.map(() => '?').join(',')})`)
    .all(...rows.map((r) => BigInt(r.id))) as { rowid: number; embedding: Uint8Array }[];
  const byId = new Map(vecs.map((v) => [Number(v.rowid), v.embedding]));
  for (const r of rows) {
    const blob = byId.get(r.id);
    if (!blob) continue;
    const copy = new Uint8Array(blob); // detach from SQLite's buffer
    out.set(contextualText(filename, { headingPath: r.heading_path, text: r.text }), new Float32Array(copy.buffer));
  }
  return out;
}

/**
 * Extract → chunk → embed → index one claimed document. Throws on failure; the worker decides
 * whether to retry. All index writes happen in one transaction so a document is never half-searchable.
 */
export async function processDocument(docId: string, attempt: number): Promise<void> {
  const doc = db
    .prepare('SELECT id, user_id, filename, stored_path, replaces_id FROM documents WHERE id = ?')
    .get(docId) as DocumentRow | undefined;
  if (!doc) return;

  const t0 = Date.now();
  const ext = path.extname(doc.stored_path).toLowerCase() === '.pdf' ? '.pdf' : '.txt';
  const extracted = await extractDocument(doc.stored_path, ext);
  const chunks = chunkDocument(extracted.lines, { keepPagesSeparate: ext === '.pdf' });
  if (chunks.length === 0) {
    throw new UserFacingError('No readable text could be extracted from this document.');
  }
  const t1 = Date.now();

  const texts = chunks.map((c) => contextualText(doc.filename, c));
  const known = previousVectors(docId, doc.filename);
  const missing = [...new Set(texts.filter((t) => !known.has(t)))];
  // Checked before every embedding request: a document deleted mid-way sends no more of its text.
  const stillOwned = () => {
    if (!ownsJob(docId, attempt)) throw new JobLostError(`document ${docId}: job no longer owned by this run`);
  };
  stillOwned();
  const fresh = missing.length > 0 ? await embedTexts(doc.user_id, missing, stillOwned) : [];
  missing.forEach((t, i) => known.set(t, fresh[i]!));
  const vectors = texts.map((t) => known.get(t)!);
  const t2 = Date.now();

  // The user may have deleted or replaced the document while we were embedding, or this run's job
  // may have been reaped and claimed again.
  if (!ownsJob(docId, attempt)) throw new JobLostError(`document ${docId}: job no longer owned by this run`);

  const replaced = withTransaction(() => {
    if (!ownsJob(docId, attempt)) throw new JobLostError(`document ${docId}: job no longer owned by this run`);
    // A staged new version: the live one it replaces goes in the same transaction, so there is
    // never a moment with both versions searchable, or with neither.
    const old = doc.replaces_id
      ? (db.prepare('SELECT id, stored_path FROM documents WHERE id = ? AND user_id = ?').get(doc.replaces_id, doc.user_id) as
          | { id: string; stored_path: string }
          | undefined)
      : undefined;
    if (old) {
      db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(old.id, doc.user_id);
      queueStoredFileDeletion(old.stored_path);
      scrubDocumentCitations(doc.user_id, old.id);
      // Questions about the replaced version may quote it: their cached query vectors go too.
      clearQueryCache(doc.user_id);
    }
    db.prepare('DELETE FROM chunks WHERE document_id = ?').run(docId);
    const insertChunk = db.prepare(
      `INSERT INTO chunks (document_id, user_id, idx, kind, heading_path, page_start, page_end, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertFts = db.prepare(
      'INSERT INTO chunks_fts (rowid, text, heading_path, filename, user_id) VALUES (?, ?, ?, ?, ?)',
    );
    // sqlite-vec requires integer rowids; node:sqlite binds plain numbers as REAL, so use BigInt.
    const insertVec = db.prepare('INSERT INTO chunks_vec (rowid, user_id, embedding) VALUES (?, ?, ?)');

    chunks.forEach((chunk, i) => {
      const rowid = BigInt(
        insertChunk.run(
          docId,
          doc.user_id,
          chunk.idx,
          chunk.kind,
          chunk.headingPath,
          chunk.pageStart,
          chunk.pageEnd,
          chunk.text,
        ).lastInsertRowid,
      );
      insertFts.run(rowid, chunk.text, chunk.headingPath, doc.filename, doc.user_id);
      insertVec.run(rowid, doc.user_id, toBlob(vectors[i]!));
    });

    db.prepare(
      `UPDATE documents
       SET status = 'ready', pages = ?, error = NULL, chunker_version = ?, embed_space = ?, updated_at = ?,
           replaces_id = NULL
       WHERE id = ?`,
    ).run(extracted.pageCount, CHUNKER_VERSION, EMBED_SPACE, Date.now(), docId);
    return old ?? null;
  });
  if (replaced) {
    await removeStoredFile(replaced.stored_path);
    checkpointAfterDelete();
  }
  const t3 = Date.now();

  logger.info(
    'ingest',
    `document ${docId} ready: pages=${extracted.pageCount} chunks=${chunks.length} ` +
      `(tables=${chunks.filter((c) => c.kind === 'table').length}) extract+chunk=${t1 - t0}ms embed=${t2 - t1}ms (${missing.length} new, ${texts.length - missing.length} reused) index=${t3 - t2}ms`,
  );
}
