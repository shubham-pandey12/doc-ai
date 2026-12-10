import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { requireAuth } from '../auth.js';
import { scrubDocumentCitations } from '../chat/citations.js';
import { aiStatus } from '../config.js';
import { UPLOADS_DIR, db, withTransaction } from '../db.js';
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
}

const DOC_COLUMNS = 'id, filename, status, pages, summary, error, created_at';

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
      const findExisting = () =>
        db
          .prepare(`SELECT ${DOC_COLUMNS}, stored_path, content_hash FROM documents WHERE user_id = ? AND filename = ?`)
          .get(userId, filename) as Existing | undefined;

      // Fast path: same name, same bytes, already indexed — nothing to do.
      const unchanged = findExisting();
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

      // New version replaces the old one atomically: the old document, its chunks and its index
      // entries (via trigger) disappear in the same transaction, so stale text is never retrievable.
      // The lookup happens inside the transaction, so two simultaneous uploads of the same name
      // replace each other instead of hitting the UNIQUE constraint.
      const replaced = withTransaction(() => {
        const existing = findExisting();
        if (existing) {
          db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(existing.id, userId);
          scrubDocumentCitations(userId, existing.id);
        }
        db.prepare(
          `INSERT INTO documents (id, user_id, filename, stored_path, content_hash, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
        ).run(docId, userId, filename, newStoredPath, contentHash, now, now);
        return existing ?? null;
      });

      newStoredPath = null;
      if (replaced) await fs.promises.unlink(replaced.stored_path).catch(() => {});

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
        }),
        replaced: Boolean(replaced),
      });
    } catch (err) {
      if (newStoredPath) await fs.promises.unlink(newStoredPath).catch(() => {});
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
    withTransaction(() => {
      db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(existing.id, userId);
      scrubDocumentCitations(userId, existing.id);
    });
    await fs.promises.unlink(existing.stored_path).catch(() => {});

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
