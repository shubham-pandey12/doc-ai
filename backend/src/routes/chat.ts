import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { runAgent, type AgentStatus, type HistoryTurn } from '../chat/agent.js';
import { parseCitationsJson, type CitationSource, type StoredCitationsPayload } from '../chat/citations.js';
import { suggestFollowUps } from '../chat/followups.js';
import { MISSING_GEMINI_KEY_MESSAGE, userHasAnswerKey, userHasEmbeddingKey } from '../gemini-keys.js';
import { checkpointAfterDelete, db, withTransaction } from '../db.js';
import { UserFacingError } from '../ingest/extract.js';
import { AiServiceError } from '../llm.js';
import { clearQueryCache } from '../ingest/embed.js';
import { logger } from '../logger.js';

const router = Router();

const chatBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(2000, 'Question must be at most 2000 characters'),
  documentIds: z.array(z.string().min(1).max(100)).max(200).optional(),
});

type MessageRow = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations_json: string | null;
  created_at: number;
};

interface AssistantMessage {
  id: string;
  role: 'assistant';
  content: string;
  sources: CitationSource[];
  /** Suggested next questions, written from the cited documents. */
  followUps?: string[];
  createdAt: number;
}

type SavedAnswerPayload = StoredCitationsPayload & Pick<AssistantMessage, 'followUps'>;

function readSavedFollowUps(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? 'null') as { followUps?: unknown } | null;
    return Array.isArray(parsed?.followUps)
      ? parsed.followUps.filter((question): question is string => typeof question === 'string')
      : [];
  } catch {
    return [];
  }
}

/** User-facing failure: an HTTP status plus a message that says what actually went wrong. */
class ChatError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function errorKind(err: unknown): 'quota' | 'busy' | 'timeout' | 'too_long' | 'failed' {
  if (err instanceof AiServiceError) return err.kind;
  // Embedding (Gemini) errors arrive as raw API errors.
  const status = (err as { status?: number })?.status;
  if (status === 429) return /PerDay|per day|billing/i.test(String((err as Error)?.message)) ? 'quota' : 'busy';
  if (typeof status === 'number' && status >= 500) return 'busy';
  return 'failed';
}

function toChatError(err: unknown): ChatError {
  if (err instanceof ChatError) return err;
  if (err instanceof UserFacingError) {
    return new ChatError(503, err.message, 'missing_key');
  }
  switch (errorKind(err)) {
    case 'quota':
      return new ChatError(
        429,
        "The AI provider's usage limit has been reached. Try again later, or enable billing on the API key.",
        'ai_quota',
      );
    case 'busy':
      return new ChatError(503, 'The AI service is busy right now. Please try again in a moment.', 'ai_busy');
    case 'too_long':
      return new ChatError(
        413,
        'This question needs more document text than the AI model accepts at once. Select fewer documents, or ask about one section.',
        'ai_too_long',
      );
    case 'timeout':
      return new ChatError(504, 'The AI service took too long to respond. Please try again.', 'ai_timeout');
    default:
      return new ChatError(502, 'The AI service is unavailable, please try again.', 'ai_failed');
  }
}

/** One question in flight per user: protects the AI quota from double-submits and parallel tabs. */
const inFlight = new Set<string>();

/**
 * The last turns, as context for the next question. An earlier answer is left out when it no
 * longer stands, so its text never reaches a new prompt: a cited document was replaced or deleted,
 * or (with documents selected) it cites a document outside the selection. The user's own questions
 * stay. The answers themselves stay in the visible history.
 */
export function recentHistory(userId: string, scope?: string[]): (HistoryTurn & {
  id: string;
  citations: StoredCitationsPayload;
})[] {
  const rows = db
    .prepare('SELECT id, role, content, citations_json FROM messages WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20')
    .all(userId) as Pick<MessageRow, 'id' | 'role' | 'content' | 'citations_json'>[];
  const inScope = scope && scope.length > 0 ? new Set(scope) : null;
  return rows
    .map(({ citations_json, ...row }) => ({ ...row, citations: parseCitationsJson(citations_json) }))
    .reverse()
    .filter((row) => {
      if (row.role !== 'assistant') return true;
      const { sources } = row.citations;
      if (sources.some((s) => s.outdated || s.deleted)) return false;
      return !inScope || sources.every((s) => inScope.has(s.documentId));
    })
    .map(({ id, role, content, citations }) => ({ id, role, content, citations }));
}

function ownedDocumentIds(userId: string, ids: string[] | undefined): string[] | undefined {
  if (!ids || ids.length === 0) return undefined;
  const unique = [...new Set(ids)];
  const owned = db
    .prepare(
      `SELECT id FROM documents WHERE user_id = ? AND status = 'ready' AND id IN (${unique.map(() => '?').join(',')})`,
    )
    .all(userId, ...unique) as { id: string }[];
  if (owned.length !== unique.length) {
    throw new ChatError(400, 'Some selected documents are no longer available. Check your selection and send the question again.', 'bad_selection');
  }
  return owned.map((r) => r.id);
}

/**
 * Answers one message with the agent (the LLM decides whether to chat, search or read documents)
 * and persists the result. Nothing is saved if the call fails or is cancelled, so a retry starts
 * from a clean history.
 */
async function answerTurn(
  userId: string,
  question: string,
  documentIds: string[] | undefined,
  options: {
    onDelta?: (text: string) => void;
    onStatus?: (status: AgentStatus) => void;
    signal?: AbortSignal;
    /** Return the answer at once and write follow-up suggestions afterwards (streaming). */
    deferFollowUps?: boolean;
  },
): Promise<{ message: AssistantMessage; followUps: (signal?: AbortSignal) => Promise<string[]> }> {
  const started = Date.now();
  const scope = ownedDocumentIds(userId, documentIds);
  const history = recentHistory(userId, scope);

  const previousSources = [...history].reverse().find((turn) => turn.role === 'assistant' && turn.citations.sources.length > 0)?.citations.sources ?? [];
  const result = await runAgent(userId, question, history, scope, options, previousSources);
  if (options.signal?.aborted) throw new ChatError(499, 'Request was cancelled', 'cancelled');
  let { content } = result;
  if (result.coverageNote) content += `\n\n**Coverage is incomplete.** ${result.coverageNote}`;
  if (result.truncated) content += '\n\n_The answer was cut short. Ask about a narrower part to see the rest._';
  const { sources } = result;
  const followUps = options.deferFollowUps ? [] : await suggestFollowUps(userId, question, result.content, sources, options.signal);
  if (options.signal?.aborted) throw new ChatError(499, 'Request was cancelled', 'cancelled');

  const now = Date.now();
  const message: AssistantMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    content,
    sources,
    ...(followUps.length ? { followUps } : {}),
    createdAt: now + 1,
  };
  const payload: SavedAnswerPayload = {
    sources,
    ...(result.mentionedFilenames.length ? { libraryFilenames: result.mentionedFilenames } : {}),
    ...(followUps.length ? { followUps } : {}),
  };

  withTransaction(() => {
    // A document this answer used may have been deleted or replaced while it was being written,
    // or the history cleared: saving it would bring deleted content back. Checked inside the
    // write transaction, so a delete cannot slip in between the check and the insert.
    const used = [...new Set([...result.seenDocumentIds, ...sources.map((s) => s.documentId)])];
    const gone = used.filter((id) => !db.prepare('SELECT 1 FROM documents WHERE id = ? AND user_id = ?').get(id, userId));
    const clearedAt = (db.prepare('SELECT history_cleared_at FROM users WHERE id = ?').get(userId) as { history_cleared_at: number } | undefined)
      ?.history_cleared_at ?? 0;
    const findMessage = db.prepare('SELECT 1 FROM messages WHERE id = ? AND user_id = ?');
    const historyRemoved = history.some((turn) => !findMessage.get(turn.id, userId));
    if (gone.length > 0 || clearedAt >= started || historyRemoved) {
      throw new ChatError(
        409,
        gone.length > 0
          ? 'A document used for this answer was deleted or replaced while it was being written. Please ask again.'
          : 'Your chat history changed while this answer was being written. Please ask again.',
        'stale_sources',
      );
    }
    const insert = db.prepare(
      'INSERT INTO messages (id, user_id, role, content, citations_json, created_at, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const questionId = crypto.randomUUID();
    insert.run(questionId, userId, 'user', question, null, now, null);
    insert.run(message.id, userId, 'assistant', content, JSON.stringify(payload), message.createdAt, questionId);
  });

  logger.info('chat', `answered in ${Date.now() - started}ms (llm=${result.llmCalls}, tools=${result.toolNames.join(',') || 'none'}, sources=${sources.length})`);
  const deferred = async (signal?: AbortSignal) => {
    if (!options.deferFollowUps) return followUps;
    const late = await suggestFollowUps(userId, question, result.content, sources, signal);
    return late.length > 0 && saveFollowUps(userId, message.id, sources, late) ? late : [];
  };
  return { message, followUps: deferred };
}

/**
 * Adds suggestions to an answer already saved. Skipped when the answer is gone or a document it
 * cites was deleted or replaced meanwhile: suggestions are written from those documents.
 */
function saveFollowUps(userId: string, messageId: string, sources: CitationSource[], followUps: string[]): boolean {
  return withTransaction(() => {
    const row = db.prepare('SELECT citations_json FROM messages WHERE id = ? AND user_id = ?').get(messageId, userId) as
      | { citations_json: string | null }
      | undefined;
    if (!row) return false;
    const exists = db.prepare('SELECT 1 FROM documents WHERE id = ? AND user_id = ?');
    if (sources.some((s) => !exists.get(s.documentId, userId))) return false;
    const payload = parseCitationsJson(row.citations_json);
    if (payload.sources.some((s) => s.deleted || s.outdated)) return false;
    db.prepare('UPDATE messages SET citations_json = ? WHERE id = ? AND user_id = ?')
      .run(JSON.stringify({ ...payload, followUps }), messageId, userId);
    return true;
  });
}

/** Validation, AI-key and concurrency checks shared by both endpoints. */
function prepare(req: Request): { userId: string; question: string; documentIds?: string[] } {
  const parsed = chatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ChatError(400, parsed.error.issues[0]?.message ?? 'Invalid input', 'invalid');
  }
  const userId = req.userId!;
  if (!userHasAnswerKey(userId) || !userHasEmbeddingKey(userId)) {
    throw new ChatError(503, `${MISSING_GEMINI_KEY_MESSAGE} to ask questions.`, 'missing_key');
  }
  if (inFlight.has(userId)) {
    throw new ChatError(409, 'Please wait for the current answer to finish.', 'busy_user');
  }
  return { userId, ...parsed.data };
}

function logFailure(err: unknown, e: ChatError): void {
  // Code, status and error type only: a provider's message can quote the prompt (logs carry no document text).
  if (e.status >= 500 || e.code.startsWith('ai_')) logger.error('chat', `${e.code} ${e.status} ${err instanceof Error ? err.name : typeof err}`);
}

router.use(requireAuth);

/** JSON endpoint: the whole answer in one response (API clients, eval). */
router.post('/', async (req: Request, res: Response) => {
  let userId: string | null = null;
  try {
    const input = prepare(req);
    userId = input.userId;
    inFlight.add(userId);
    const { message } = await answerTurn(input.userId, input.question, input.documentIds, {});
    res.json({ message });
  } catch (err) {
    const e = toChatError(err);
    logFailure(err, e);
    res.status(e.status).json({ error: e.message, code: e.code });
  } finally {
    if (userId) inFlight.delete(userId);
  }
});

/**
 * Streaming endpoint (Server-Sent Events over a POST response):
 *   event: status data: {"label": "Searching…"}     tool activity: drop any draft text
 *   event: delta  data: {"text": "..."}            draft text as the model writes it
 *   event: final  data: {"message": {...}}         grounded answer: replaces the draft
 *   event: followups data: {"messageId", "followUps"} suggested next questions, after the answer is saved
 *   event: error  data: {"error": "...", "code"}   nothing was saved
 * Errors before the stream starts (validation, missing key, busy) are plain JSON responses.
 * Closing the connection cancels the LLM call.
 */
router.post('/stream', async (req: Request, res: Response) => {
  let input: ReturnType<typeof prepare>;
  try {
    input = prepare(req);
  } catch (err) {
    const e = toChatError(err);
    res.status(e.status).json({ error: e.message, code: e.code });
    return;
  }

  const { userId } = input;
  inFlight.add(userId);
  let released = false;
  const release = () => {
    // Once released, the lock may belong to the user's next question: never clear it twice.
    if (!released) inFlight.delete(userId);
    released = true;
  };
  const controller = new AbortController();
  let finished = false;
  res.on('close', () => {
    if (!finished) controller.abort();
  });

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const writable = () => !res.writableEnded && !res.destroyed;
  const send = (event: string, data: unknown) => {
    if (writable()) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  // Keeps proxies from closing the connection while retrieval runs.
  const heartbeat = setInterval(() => {
    if (writable()) res.write(': ping\n\n');
  }, 15_000);

  try {
    const { message, followUps } = await answerTurn(userId, input.question, input.documentIds, {
      signal: controller.signal,
      onDelta: (text) => send('delta', { text }),
      onStatus: (status) => send('status', status),
      deferFollowUps: true,
    });
    send('final', { message });
    // The answer is saved and shown; the user may ask the next question while suggestions are written.
    release();
    try {
      const late = await followUps(controller.signal);
      if (late.length > 0) send('followups', { messageId: message.id, followUps: late });
    } catch {
      // Best effort: suggestions never fail an answer that was already delivered.
    }
  } catch (err) {
    if (controller.signal.aborted) {
      logger.info('chat', 'client disconnected; answer cancelled and not saved');
    } else {
      const e = toChatError(err);
      logFailure(err, e);
      send('error', { error: e.message, code: e.code, status: e.status });
    }
  } finally {
    finished = true;
    clearInterval(heartbeat);
    release();
    if (!res.writableEnded) res.end();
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
      .all(req.userId!) as MessageRow[];

    rows.reverse();

    const messages = rows.map((row) => {
      if (row.role === 'user') {
        return {
          id: row.id,
          role: 'user' as const,
          content: row.content,
          sources: [] as CitationSource[],
          createdAt: row.created_at,
        };
      }
      const { sources } = parseCitationsJson(row.citations_json);
      const followUps = readSavedFollowUps(row.citations_json);
      return {
        id: row.id,
        role: 'assistant' as const,
        content: row.content,
        sources,
        ...(followUps.length ? { followUps } : {}),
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
    withTransaction(() => {
      db.prepare('UPDATE users SET history_cleared_at = ? WHERE id = ?').run(Date.now(), req.userId!);
      db.prepare('DELETE FROM messages WHERE user_id = ?').run(req.userId!);
    });
    clearQueryCache(req.userId!);
    checkpointAfterDelete();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
