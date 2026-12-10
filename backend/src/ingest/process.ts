import crypto from 'node:crypto';
import path from 'node:path';
import { db } from '../db.js';
import { chunkPages } from './chunk.js';
import { embedTexts } from './embed.js';
import { UserFacingError, extractDocument } from './extract.js';
import { summariseDocument } from './summarise.js';

interface DocumentLookup {
  id: string;
  filename: string;
  stored_path: string;
}

function documentStillExists(docId: string, userId: string): boolean {
  const row = db
    .prepare('SELECT id FROM documents WHERE id = ? AND user_id = ?')
    .get(docId, userId);
  return Boolean(row);
}

export async function processDocument(docId: string, userId: string): Promise<void> {
  const totalStart = Date.now();
  const doc = db
    .prepare('SELECT id, filename, stored_path FROM documents WHERE id = ? AND user_id = ?')
    .get(docId, userId) as DocumentLookup | undefined;

  if (!doc) return;

  try {
    const ext = path.extname(doc.stored_path).toLowerCase() === '.pdf' ? '.pdf' : '.txt';

    const tExtract = Date.now();
    const { pages } = await extractDocument(doc.stored_path, ext);
    const extractMs = Date.now() - tExtract;

    const tChunk = Date.now();
    const chunks = chunkPages(pages);
    const chunkMs = Date.now() - tChunk;

    if (chunks.length === 0) {
      throw new UserFacingError('No readable text could be extracted from this document.');
    }

    const tEmbed = Date.now();
    const embeddings = await embedTexts(chunks.map((c) => c.text));
    const embedMs = Date.now() - tEmbed;

    if (!documentStillExists(docId, userId)) {
      console.log(`[ingest] doc=${docId} deleted/replaced before store; stopping.`);
      return;
    }

    const tStore = Date.now();
    db.exec('BEGIN');
    try {
      const insertChunk = db.prepare(
        `INSERT INTO chunks (id, document_id, user_id, idx, page, text, embedding)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]!;
        const embedding = embeddings[i]!;
        insertChunk.run(
          crypto.randomUUID(),
          docId,
          userId,
          i,
          chunk.page,
          chunk.text,
          embedding,
        );
      }

      db.prepare(
        `UPDATE documents
         SET status = 'ready', pages = ?, error = NULL
         WHERE id = ? AND user_id = ?`,
      ).run(pages.length, docId, userId);

      db.exec('COMMIT');
    } catch (dbErr) {
      db.exec('ROLLBACK');
      throw dbErr;
    }
    const storeMs = Date.now() - tStore;

    const tSummarise = Date.now();
    const fullText = pages.map((p) => p.text).join('\n\n');
    const summary = await summariseDocument(fullText);
    if (summary && documentStillExists(docId, userId)) {
      db.prepare('UPDATE documents SET summary = ? WHERE id = ? AND user_id = ?').run(
        summary,
        docId,
        userId,
      );
    }
    const summariseMs = Date.now() - tSummarise;

    console.log(
      `[ingest] doc=${docId} (${doc.filename}) ready: pages=${pages.length} chunks=${chunks.length} ` +
        `extract=${extractMs}ms chunk=${chunkMs}ms embed=${embedMs}ms store=${storeMs}ms summarise=${summariseMs}ms total=${Date.now() - totalStart}ms`,
    );
  } catch (err) {
    const userMessage =
      err instanceof UserFacingError
        ? err.message
        : 'Failed to process document. Please try again.';

    if (!(err instanceof UserFacingError)) {
      console.error(`[ingest] doc=${docId} (${doc.filename}) failed:`, err);
    } else {
      console.warn(`[ingest] doc=${docId} (${doc.filename}) failed: ${userMessage}`);
    }

    if (documentStillExists(docId, userId)) {
      db.prepare(
        `UPDATE documents
         SET status = 'failed', error = ?
         WHERE id = ? AND user_id = ?`,
      ).run(userMessage, docId, userId);
    }
  }
}
