import path from 'node:path';
import { config } from '../config.js';
import { EMBED_SPACE, db, withTransaction } from '../db.js';
import { CHUNKER_VERSION, chunkDocument, contextualText } from './chunk.js';
import { embedTexts } from './embed.js';
import { UserFacingError, extractDocument } from './extract.js';
import { summariseDocument } from './summarise.js';

interface DocumentRow {
  id: string;
  user_id: string;
  filename: string;
  stored_path: string;
}

const stillProcessing = (docId: string) =>
  Boolean(db.prepare("SELECT 1 FROM documents WHERE id = ? AND status = 'processing'").get(docId));

const toBlob = (vec: Float32Array) => new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);

/**
 * Extract → chunk → embed → index one claimed document. Throws on failure; the worker decides
 * whether to retry. All index writes happen in one transaction so a document is never half-searchable.
 */
export async function processDocument(docId: string): Promise<void> {
  const doc = db
    .prepare('SELECT id, user_id, filename, stored_path FROM documents WHERE id = ?')
    .get(docId) as DocumentRow | undefined;
  if (!doc) return;

  const t0 = Date.now();
  const ext = path.extname(doc.stored_path).toLowerCase() === '.pdf' ? '.pdf' : '.txt';
  const extracted = await extractDocument(doc.stored_path, ext);
  const chunks = chunkDocument(extracted.lines);
  if (chunks.length === 0) {
    throw new UserFacingError('No readable text could be extracted from this document.');
  }
  const t1 = Date.now();

  const vectors = await embedTexts(chunks.map((c) => contextualText(doc.filename, c)));
  const t2 = Date.now();

  // The user may have deleted or replaced the document while we were embedding.
  if (!stillProcessing(docId)) return;

  withTransaction(() => {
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
       SET status = 'ready', pages = ?, error = NULL, chunker_version = ?, embed_space = ?, updated_at = ?
       WHERE id = ?`,
    ).run(extracted.pageCount, CHUNKER_VERSION, EMBED_SPACE, Date.now(), docId);
  });
  const t3 = Date.now();

  console.log(
    `[ingest] ${doc.filename} ready: pages=${extracted.pageCount} chunks=${chunks.length} ` +
      `(tables=${chunks.filter((c) => c.kind === 'table').length}) extract+chunk=${t1 - t0}ms embed=${t2 - t1}ms index=${t3 - t2}ms`,
  );

  // Summary is best-effort: it runs after the job is done, outside the worker slot (and has its own timeout).
  // Off by default (SUMMARIES=off): it would cost one LLM call per upload.
  if (config.SUMMARIES === 'on') {
    const excerpt = chunks.slice(0, 8).map((c) => c.text).join('\n\n');
    void summariseDocument(excerpt).then((summary) => {
      if (summary) db.prepare("UPDATE documents SET summary = ? WHERE id = ? AND status = 'ready'").run(summary, docId);
    });
  }
}
