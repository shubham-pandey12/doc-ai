import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { requireAuth } from '../auth.js';
import { purgeDocumentFromHistory } from '../chat/citations.js';
import { aiStatus } from '../config.js';
import { UPLOADS_DIR, checkpointAfterDelete, db, removeStoredFile, withTransaction } from '../db.js';
import { kickWorker } from '../ingest/worker.js';

const router = Router();

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const TEXT_EXTENSIONS = new Set(['.txt', '.md']);
const UNSUPPORTED = 'Only PDF, TXT and Markdown files are supported';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

type Status = 'queued' | 'processing' | 'ready' | 'failed';

interface DocumentRow {
  id: string;
  filename: string;
  status: Status;
  pages: number | null;
  summary: string | null;
  error: string | null;
  created_at: number;
  replaces_id?: string | null;
}

const DOC_COLUMNS = 'id, filename, status, pages, summary, error, created_at, replaces_id';

function serializeDocument(row: DocumentRow) {
  return {
    id: row.id,
    filename: row.filename,
    // The UI treats queued and processing the same: "being processed".
    status: row.status === 'queued' ? 'processing' : row.status,
    pages: row.pages,
    summary: row.summary,
    error: row.error,
    createdAt: row.created_at,
    // A new version being indexed: the live document with this id stays in use until it is ready.
    replacesId: row.replaces_id ?? null,
  };
}

function isValidPdf(buffer: Buffer): boolean {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

function isValidUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

function requireEmbeddings(res: Response, action: string): boolean {
  if (aiStatus.embeddings) return true;
  res.status(503).json({
    error: `${action}: the server is missing GEMINI_API_KEY. Add it to .env and restart.`,
  });
  return false;
}

router.use(requireAuth);

router.get('/', (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = db
      .prepare(`SELECT ${DOC_COLUMNS} FROM documents WHERE user_id = ? ORDER BY created_at DESC`)
      .all(req.userId!) as unknown as DocumentRow[];
    res.json({ documents: rows.map(serializeDocument) });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  (_req: Request, res: Response, next: NextFunction) => {
    // Checked before reading the body so an upload that cannot be processed costs nothing.
    if (requireEmbeddings(res, 'Uploads are disabled')) next();
  },
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        res
          .status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
          .json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large. Maximum size is 25 MB.' : err.message });
        return;
      }
      if (err) {
        next(err);
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response, next: NextFunction) => {
    let newStoredPath: string | null = null;
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }

      const filename = file.originalname.trim().slice(0, 255);
      const ext = path.extname(filename).toLowerCase();
      const valid =
        (ext === '.pdf' && isValidPdf(file.buffer)) || (TEXT_EXTENSIONS.has(ext) && isValidUtf8Text(file.buffer));
      if (!filename || !valid) {
        res.status(400).json({ error: UNSUPPORTED });
        return;
      }

      const userId = req.userId!;
      const contentHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
      type Existing = DocumentRow & { stored_path: string; content_hash: string | null };
      const findLive = () =>
        db
          .prepare(
            `SELECT ${DOC_COLUMNS}, stored_path, content_hash FROM documents
             WHERE user_id = ? AND filename = ? AND replaces_id IS NULL`,
          )
          .get(userId, filename) as Existing | undefined;

      // Fast path: same name, same bytes, already indexed — nothing to do.
      const unchanged = findLive();
      if (unchanged && unchanged.content_hash === contentHash && unchanged.status === 'ready') {
        res.status(200).json({ document: serializeDocument(unchanged), unchanged: true });
        return;
      }

      const userDir = path.join(UPLOADS_DIR, userId);
      await fs.promises.mkdir(userDir, { recursive: true });
      // Stored under a random name; the user's filename never touches the filesystem.
      newStoredPath = path.join(userDir, `${crypto.randomUUID()}${ext === '.pdf' ? '.pdf' : '.txt'}`);
      await fs.promises.writeFile(newStoredPath, file.buffer);

      const docId = crypto.randomUUID();
      const now = Date.now();

      // A new version of an indexed document is staged: it is indexed next to the live one, which
      // stays searchable, and replaces it in one transaction once it is ready (see processDocument).
      // If the new version fails, the old one is still there. A live document with no index yet
      // (never processed, or failed) has nothing worth keeping and is replaced at once.
      // The lookup runs inside the transaction, so simultaneous uploads of one name stay consistent.
      const result = withTransaction(() => {
        const live = findLive();
        const filesToRemove: string[] = [];
        // An earlier staged version of this name is superseded by this upload.
        const earlier = db
          .prepare('SELECT id, stored_path FROM documents WHERE user_id = ? AND filename = ? AND replaces_id IS NOT NULL')
          .all(userId, filename) as { id: string; stored_path: string }[];
        for (const e of earlier) {
          db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(e.id, userId);
          filesToRemove.push(e.stored_path);
        }
        let replacesId: string | null = null;
        // Anything already indexed is kept live, including a document being re-indexed after an
        // upgrade (its old chunks stay searchable until the new version replaces it).
        const indexed = live && db.prepare('SELECT 1 FROM chunks WHERE document_id = ? LIMIT 1').get(live.id);
        if (live && indexed) {
          replacesId = live.id;
        } else if (live) {
          db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(live.id, userId);
          filesToRemove.push(live.stored_path);
        }
        db.prepare(
          `INSERT INTO documents (id, user_id, filename, stored_path, content_hash, status, created_at, updated_at, replaces_id)
           VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
        ).run(docId, userId, filename, newStoredPath, contentHash, now, now, replacesId);
        return { live: live ?? null, replacesId, filesToRemove };
      });

      newStoredPath = null;
      for (const f of result.filesToRemove) await removeStoredFile(f);

      kickWorker();
      res.status(201).json({
        document: serializeDocument({
          id: docId,
          filename,
          status: 'queued',
          pages: null,
          summary: null,
          error: null,
          created_at: now,
          replaces_id: result.replacesId,
        }),
        replaced: Boolean(result.live),
        // The previous version stays in use until this one is ready.
        staged: Boolean(result.replacesId),
      });
    } catch (err) {
      if (newStoredPath) await removeStoredFile(newStoredPath);
      next(err);
    }
  },
);

router.post('/:id/retry', (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.userId!;
    const doc = db
      .prepare(`SELECT ${DOC_COLUMNS}, stored_path FROM documents WHERE id = ? AND user_id = ?`)
      .get(req.params.id, userId) as (DocumentRow & { stored_path: string }) | undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (doc.status !== 'failed') {
      res.status(409).json({ error: 'Only failed documents can be retried' });
      return;
    }
    if (!requireEmbeddings(res, 'Cannot retry')) return;
    if (!fs.existsSync(doc.stored_path)) {
      res.status(410).json({ error: 'The original file is no longer available. Please upload it again.' });
      return;
    }

    db.prepare(
      `UPDATE documents SET status = 'queued', error = NULL, summary = NULL, pages = NULL,
         attempts = 0, next_attempt_at = 0, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(Date.now(), doc.id, userId);
    kickWorker();

    res.json({ document: serializeDocument({ ...doc, status: 'queued', error: null, summary: null, pages: null }) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.userId!;
    const existing = db
      .prepare('SELECT id, stored_path FROM documents WHERE id = ? AND user_id = ?')
      .get(req.params.id, userId) as { id: string; stored_path: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    // Chunks cascade from the document, and a trigger removes their vector and keyword entries.
    // Answers that used the document are removed from chat history with it.
    const removedMessages = withTransaction(() => {
      db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(existing.id, userId);
      // A new version waiting to replace this document becomes the live one.
      db.prepare('UPDATE documents SET replaces_id = NULL WHERE replaces_id = ? AND user_id = ?').run(existing.id, userId);
      return purgeDocumentFromHistory(userId, existing.id);
    });
    await removeStoredFile(existing.stored_path);
    checkpointAfterDelete();

    res.json({ ok: true, removedMessages });
  } catch (err) {
    next(err);
  }
});

export default router;
