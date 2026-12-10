import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { requireAuth } from '../auth.js';
import { scrubDocumentCitations } from '../chat/citations.js';
import { UPLOADS_DIR, db } from '../db.js';
import { processDocument } from '../ingest/process.js';

const router = Router();

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

interface DocumentRow {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
  pages: number | null;
  summary: string | null;
  error: string | null;
  created_at: number;
}

function serializeDocument(row: DocumentRow) {
  return {
    id: row.id,
    filename: row.filename,
    status: row.status,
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

router.use(requireAuth);

router.get('/', (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = db
      .prepare(
        `SELECT id, filename, status, pages, summary, error, created_at
         FROM documents
         WHERE user_id = ?
         ORDER BY created_at DESC`,
      )
      .all(req.userId!) as unknown as DocumentRow[];

    res.json({ documents: rows.map(serializeDocument) });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'File is too large. Maximum size is 25 MB.' });
          return;
        }
        res.status(400).json({ error: err.message });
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
      if (!filename) {
        res.status(400).json({ error: 'Invalid filename' });
        return;
      }

      const ext = path.extname(filename).toLowerCase();
      if (ext !== '.pdf' && ext !== '.txt') {
        res.status(400).json({ error: 'Only PDF and TXT files are supported' });
        return;
      }

      if (ext === '.pdf' && !isValidPdf(file.buffer)) {
        res.status(400).json({ error: 'Only PDF and TXT files are supported' });
        return;
      }

      if (ext === '.txt' && !isValidUtf8Text(file.buffer)) {
        res.status(400).json({ error: 'Only PDF and TXT files are supported' });
        return;
      }

      const userId = req.userId!;
      const userDir = path.join(UPLOADS_DIR, userId);
      await fs.promises.mkdir(userDir, { recursive: true });

      const storedFilename = `${crypto.randomUUID()}${ext}`;
      newStoredPath = path.join(userDir, storedFilename);
      await fs.promises.writeFile(newStoredPath, file.buffer);

      const docId = crypto.randomUUID();
      const createdAt = Date.now();
      let oldStoredPath: string | null = null;

      db.exec('BEGIN');
      try {
        const existing = db
          .prepare('SELECT id, stored_path FROM documents WHERE user_id = ? AND filename = ?')
          .get(userId, filename) as { id: string; stored_path: string } | undefined;

        if (existing) {
          oldStoredPath = existing.stored_path;
          db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(existing.id, userId);
          scrubDocumentCitations(userId, existing.id);
        }

        db.prepare(
          `INSERT INTO documents (id, user_id, filename, stored_path, status, created_at)
           VALUES (?, ?, ?, ?, 'processing', ?)`,
        ).run(docId, userId, filename, newStoredPath, createdAt);

        db.exec('COMMIT');
      } catch (dbErr) {
        db.exec('ROLLBACK');
        throw dbErr;
      }

      // Transaction committed; remove old file if we replaced a previous version
      newStoredPath = null;
      if (oldStoredPath) {
        await fs.promises.unlink(oldStoredPath).catch(() => {});
      }

      res.status(201).json({
        document: {
          id: docId,
          filename,
          status: 'processing',
          pages: null,
          summary: null,
          error: null,
          createdAt,
        },
      });

      setImmediate(() => {
        void processDocument(docId, userId).catch((bgErr) => {
          console.error('[ingest] unhandled background error:', bgErr);
        });
      });
    } catch (err) {
      if (newStoredPath) {
        await fs.promises.unlink(newStoredPath).catch(() => {});
      }
      next(err);
    }
  },
);

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.userId!;
    const docId = req.params.id;

    const existing = db
      .prepare('SELECT id, stored_path FROM documents WHERE id = ? AND user_id = ?')
      .get(docId, userId) as { id: string; stored_path: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM documents WHERE id = ? AND user_id = ?').run(existing.id, userId);
      scrubDocumentCitations(userId, existing.id);
      db.exec('COMMIT');
    } catch (dbErr) {
      db.exec('ROLLBACK');
      throw dbErr;
    }
    await fs.promises.unlink(existing.stored_path).catch(() => {});

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
