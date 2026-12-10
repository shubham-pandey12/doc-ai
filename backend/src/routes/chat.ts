import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { NOT_FOUND_MESSAGE, generateGroundedAnswer, type HistoryTurn } from '../chat/answer.js';
import {
  parseCitationsJson,
  type CitationSource,
  type StoredCitationsPayload,
} from '../chat/citations.js';
import { retrievePassages } from '../chat/retrieve.js';
import { missingAiKeys } from '../config.js';
import { db } from '../db.js';

const router = Router();

const chatBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(2000, 'Question must be at most 2000 characters'),
  documentIds: z.array(z.string().min(1)).optional(),
});

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations_json: string | null;
  created_at: number;
}

router.use(requireAuth);

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }

    const missing = missingAiKeys();
    if (missing.length > 0) {
      res.status(503).json({
        error: `Chat is disabled: the server is missing ${missing.join(' and ')}. Add ${missing.length > 1 ? 'them' : 'it'} to .env and restart.`,
      });
      return;
    }

    const userId = req.userId!;
    const { question, documentIds } = parsed.data;

    // Last 4 messages for conversational context (chronological)
    const recentRows = db
      .prepare(
        `SELECT role, content
         FROM messages
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 4`,
      )
      .all(userId) as unknown as HistoryTurn[];
    recentRows.reverse();

    const prevUserMessage = [...recentRows].reverse().find((m) => m.role === 'user');
    const queryText = prevUserMessage ? `${prevUserMessage.content}\n${question}` : question;

    let content: string;
    let sources: CitationSource[];
    let notFound: boolean;
    let closestMatches: CitationSource[] | undefined;

    try {
      const retrieval = await retrievePassages(userId, queryText, documentIds);

      if (retrieval.belowThreshold) {
        content = NOT_FOUND_MESSAGE;
        sources = [];
        notFound = true;
        closestMatches =
          retrieval.closestMatches.length > 0
            ? retrieval.closestMatches.map((p, idx) => ({
                n: idx + 1,
                documentId: p.documentId,
                filename: p.filename,
                page: p.page,
                excerpt: p.text,
                score: Number(p.score.toFixed(3)),
              }))
            : undefined;
      } else {
        const answer = await generateGroundedAnswer(question, retrieval.top, recentRows);
        content = answer.content;
        sources = answer.sources;
        notFound = answer.notFound;
        if (notFound && retrieval.closestMatches.length > 0) {
          closestMatches = retrieval.closestMatches.map((p, idx) => ({
            n: idx + 1,
            documentId: p.documentId,
            filename: p.filename,
            page: p.page,
            excerpt: p.text,
            score: Number(p.score.toFixed(3)),
          }));
        }
      }
    } catch (aiErr) {
      console.error('[chat] AI service error:', aiErr);
      res.status(502).json({ error: 'The AI service is unavailable, please try again.' });
      return;
    }

    const now = Date.now();
    const userMsgId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();
    const citationsPayload: StoredCitationsPayload = {
      sources,
      notFound,
      ...(closestMatches ? { closestMatches } : {}),
    };

    db.exec('BEGIN');
    try {
      const insertMsg = db.prepare(
        `INSERT INTO messages (id, user_id, role, content, citations_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insertMsg.run(userMsgId, userId, 'user', question, null, now);
      insertMsg.run(
        assistantMsgId,
        userId,
        'assistant',
        content,
        JSON.stringify(citationsPayload),
        now + 1,
      );
      db.exec('COMMIT');
    } catch (dbErr) {
      db.exec('ROLLBACK');
      throw dbErr;
    }

    res.json({
      message: {
        id: assistantMsgId,
        role: 'assistant' as const,
        content,
        sources,
        notFound,
        ...(closestMatches ? { closestMatches } : {}),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/history', (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = db
      .prepare(
        `SELECT id, role, content, citations_json, created_at
         FROM messages
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 100`,
      )
      .all(req.userId!) as unknown as MessageRow[];

    rows.reverse();

    const messages = rows.map((row) => {
      if (row.role === 'user') {
        return {
          id: row.id,
          role: 'user' as const,
          content: row.content,
          sources: [] as CitationSource[],
          notFound: false,
          createdAt: row.created_at,
        };
      }
      const parsed = parseCitationsJson(row.citations_json);
      return {
        id: row.id,
        role: 'assistant' as const,
        content: row.content,
        sources: parsed.sources,
        notFound: parsed.notFound,
        ...(parsed.closestMatches ? { closestMatches: parsed.closestMatches } : {}),
        createdAt: row.created_at,
      };
    });

    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

router.delete('/history', (req: Request, res: Response, next: NextFunction) => {
  try {
    db.prepare('DELETE FROM messages WHERE user_id = ?').run(req.userId!);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
