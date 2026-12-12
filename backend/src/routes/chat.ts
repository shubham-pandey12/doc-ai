import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { NOT_FOUND_MESSAGE, droppedFacts, generateGroundedAnswer, recoverAnswerFromExcerpts, type HistoryTurn } from '../chat/answer.js';
import { chatReply, classifyIntent, isSmallTalk } from '../chat/intent.js';
import { rewriteSearchQuery } from '../chat/query-rewrite.js';
import { parseCitationsJson, type CitationSource, type StoredCitationsPayload } from '../chat/citations.js';
import { isFallbackAcknowledgment, planConversation, revisesPreviousAnswer } from '../chat/conversation.js';
import { retrievePassages, type RetrievedPassage } from '../chat/retrieve.js';
import { missingAiKeys } from '../config.js';
import { checkpointAfterDelete, db, withTransaction } from '../db.js';
import { AiServiceError, MAX_REQUESTS_PER_ANSWER } from '../llm.js';
import { clearQueryCache } from '../ingest/embed.js';

const router = Router();

const chatBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(2000, 'Question must be at most 2000 characters'),
  documentIds: z.array(z.string().min(1).max(100)).max(200).optional(),
});

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations_json: string | null;
  created_at: number;
}

export interface AssistantMessage {
  id: string;
  role: 'assistant';
  content: string;
  sources: CitationSource[];
  notFound: boolean;
  closestMatches?: CitationSource[];
  /** Suggested next questions the documents can answer. */
  followUps?: string[];
  createdAt: number;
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

const toSource = (p: RetrievedPassage, idx: number): CitationSource => ({
  n: idx + 1,
  documentId: p.documentId,
  filename: p.filename,
  page: p.pageStart,
  pageEnd: p.pageEnd,
  section: p.headingPath || undefined,
  excerpt: p.text,
});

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
    .prepare('SELECT id, role, content, citations_json, reply_to FROM messages WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20')
    .all(userId) as unknown as (Pick<MessageRow, 'id' | 'role' | 'content' | 'citations_json'> & { reply_to: string | null })[];
  const inScope = scope && scope.length > 0 ? new Set(scope) : null;
  const turns = rows.map(({ citations_json, ...row }) => ({ ...row, citations: parseCitationsJson(citations_json) }));
  const smallTalk = new Set(turns.filter((row) => row.role === 'user' && isSmallTalk(row.content)).map((row) => row.id));
  for (const turn of turns) {
    if (turn.role === 'assistant' && turn.citations.route === 'reply' && turn.reply_to) smallTalk.add(turn.reply_to);
  }
  return turns
    .reverse()
    .filter((row) => !smallTalk.has(row.id) && (!row.reply_to || !smallTalk.has(row.reply_to)))
    .filter((row) => {
      if (row.role !== 'assistant') return true;
      if (row.citations.general || row.citations.route === 'reply') return false;
      const { sources, closestMatches } = row.citations;
      const cited = [...sources, ...(closestMatches ?? [])];
      if (cited.some((s) => s.outdated || s.deleted)) return false;
      return !inScope || cited.every((s) => inScope.has(s.documentId));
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
  if (owned.length === 0) {
    throw new ChatError(400, 'None of the selected documents are available. Refresh and try again.', 'bad_selection');
  }
  return owned.map((r) => r.id);
}

interface LibraryRow {
  filename: string;
  status: 'queued' | 'processing' | 'ready' | 'failed';
  pages: number | null;
}

/** "What documents do I have?" is answered from the database: exact, instant, no LLM. */
function describeLibrary(userId: string): { content: string; filenames: string[] } {
  const docs = db
    .prepare('SELECT filename, status, pages FROM documents WHERE user_id = ? ORDER BY filename COLLATE NOCASE')
    .all(userId) as unknown as LibraryRow[];
  if (docs.length === 0) {
    return { content: 'You have no documents yet. Upload a PDF or text file to start asking questions.', filenames: [] };
  }
  const ready = docs.filter((d) => d.status === 'ready');
  const lines = docs.map((d) => {
    const pages = d.pages === null ? '' : ` (${d.pages} page${d.pages === 1 ? '' : 's'})`;
    const state =
      d.status === 'ready' ? ' — ready' : d.status === 'failed' ? ' — could not be processed' : ' — still processing';
    return `- **${d.filename}**${pages}${state}`;
  });
  return {
    content: `You have ${docs.length} document${docs.length === 1 ? '' : 's'} (${ready.length} ready to search):\n\n${lines.join('\n')}`,
    filenames: [...new Set(docs.map((doc) => doc.filename))],
  };
}

function readyDocuments(userId: string): { id: string; filename: string }[] {
  return db.prepare("SELECT id, filename FROM documents WHERE user_id = ? AND status = 'ready'").all(userId) as {
    id: string;
    filename: string;
  }[];
}

/**
 * Answers one question and persists the verified result. Document lookups have one bounded recovery.
 * Greetings and library questions need no search and no LLM.
 * Nothing is saved if the call fails or is cancelled, so a retry starts from a clean history.
 */
async function answerTurn(
  userId: string,
  question: string,
  documentIds: string[] | undefined,
  options: { onDelta?: (text: string) => void; signal?: AbortSignal },
): Promise<AssistantMessage> {
  const started = Date.now();
  const scope = ownedDocumentIds(userId, documentIds);
  const history = recentHistory(userId, scope);

  const documents = readyDocuments(userId);
  const selectedFiles = scope?.length
    ? documents.filter(({ id }) => scope.includes(id)).map(({ filename }) => filename)
    : undefined;
  const filenames = documents.map(({ filename }) => filename);
  const originalIntent = classifyIntent(question, filenames, selectedFiles);
  const fastPath = originalIntent.kind === 'chat' || originalIntent.kind === 'meta';
  const budget = { remaining: MAX_REQUESTS_PER_ANSWER };
  const plan = fastPath ? undefined : await planConversation(question, history, options.signal, budget);
  if (options.signal?.aborted) throw new ChatError(499, 'Request was cancelled', 'cancelled');
  const searchQuestion = plan?.action === 'search' ? plan.query ?? question : question;
  const intent = searchQuestion !== question && !originalIntent.explicitDocuments?.length && !originalIntent.unresolvedVersion
    ? classifyIntent(searchQuestion, filenames, selectedFiles) : originalIntent;
  const revision = plan?.action === 'revise' || (!plan && revisesPreviousAnswer(question));
  const fallbackAck = !plan && isFallbackAcknowledgment(question);
  const previous = revision ? [...history].reverse()
    .find((turn) => turn.role === 'assistant' && turn.citations.sources.length > 0) : undefined;

  let content = NOT_FOUND_MESSAGE;
  let sources: CitationSource[] = [];
  let followUps: string[] = [];
  let notFound = true;
  let llmCalls = fastPath ? 0 : 1;
  let libraryFilenames: string[] | undefined;
  let retrieval: Awaited<ReturnType<typeof retrievePassages>> | null = null;
  let route: NonNullable<StoredCitationsPayload['route']> = 'search';

  if (originalIntent.kind === 'meta') {
    route = 'meta';
    ({ content, filenames: libraryFilenames } = describeLibrary(userId));
    notFound = false;
    options.onDelta?.(content);
  } else if (originalIntent.kind === 'chat' || plan?.action === 'reply' || fallbackAck) {
    route = 'reply';
    content = plan?.action === 'reply' ? plan.content : fallbackAck && !fastPath ? 'Got it.' : chatReply(question);
    notFound = false;
    options.onDelta?.(content);
  } else if (intent.unresolvedVersion) {
    content = `Which document does “${intent.unresolvedVersion}” refer to? Use the full file name or select the document in your library.`;
    notFound = false;
    options.onDelta?.(content);
  } else if (revision) {
    route = 'revise';
    const passages: RetrievedPassage[] = (previous?.citations.sources ?? []).flatMap((source) => source.excerpt ? [{
      chunkId: source.n,
      documentId: source.documentId,
      filename: source.filename,
      headingPath: source.section ?? '',
      kind: source.kind ?? 'prose',
      pageStart: source.page,
      pageEnd: source.pageEnd ?? source.page,
      text: source.excerpt,
      similarity: null,
      relevance: null,
    }] : []);
    if (previous && passages.length) {
      llmCalls++;
      const answer = await generateGroundedAnswer(question, passages, [previous], {
        ...options,
        mode: 'revision',
        budget,
      });
      if (answer.notFound) {
        content = previous.content;
        sources = previous.citations.sources;
      } else {
        ({ content, sources } = answer);
      }
    } else {
      content = 'Which document answer would you like me to rephrase?';
      options.onDelta?.(content);
    }
    notFound = false;
  } else if (documents.length > 0) {
    const searchOptions = { documentIds: scope, history, intent };
    const summaryMode = intent.kind === 'wholedoc';
    let retriedSearch = false;
    const retrySearch = async (first: Awaited<ReturnType<typeof retrievePassages>>, allowRewrite = true) => {
      if (retriedSearch || summaryMode || options.signal?.aborted || first.debug.intent === 'whole-scope' ||
          first.debug.reason === 'named document outside scope' || (selectedFiles?.length ?? documents.length) === 0) return first;
      retriedSearch = true;
      let rewrites: string[] = [];
      if (allowRewrite && budget.remaining >= 2) {
        llmCalls++;
        rewrites = await rewriteSearchQuery(searchQuestion, history, budget, options.signal);
      }
      if (options.signal?.aborted) return first;
      const retry = await retrievePassages(userId, searchQuestion, {
        ...searchOptions,
        recovery: true,
        keywordOnly: first.debug.embeddingUnavailable === true,
        rewrites,
      });
      return !retry.notFound || (first.notFound && retry.closestMatches.length > 0) ? retry : first;
    };
    retrieval = await retrievePassages(userId, searchQuestion, searchOptions);
    if (retrieval.notFound || (retrieval.confidence === 'medium' && retrieval.debug.embeddingUnavailable === true)) {
      retrieval = await retrySearch(retrieval);
    }
    if (!retrieval.notFound && !options.signal?.aborted) {
      llmCalls++;
      let answer = await generateGroundedAnswer(searchQuestion, retrieval.passages, history, {
        ...options,
        mode: summaryMode ? 'summary' : 'answer',
        budget,
      });
      // A draft that lost sentences to the grounding check is rewritten once, in the documents' own words,
      // so the reader gets the complete answer rather than a partial one.
      const lost = droppedFacts(answer.dropped);
      if (!answer.notFound && lost.length > 0 && budget.remaining > 0 && !options.signal?.aborted) {
        llmCalls++;
        try {
          const retry = await generateGroundedAnswer(searchQuestion, retrieval.passages, history, {
            signal: options.signal,
            mode: summaryMode ? 'summary' : 'answer',
            budget,
            instruction:
              'Use the exact wording, figures and conditions of the evidence. Cite, on every sentence, the passage that states it. ' +
              'State a rule that starts on a future date only with that date. Do not generalise or add anything the evidence does not say.',
          });
          if (!retry.notFound && droppedFacts(retry.dropped).length < lost.length) {
            console.info('[answer] rewrite kept more verified statements');
            answer = retry;
          }
        } catch (err) {
          if (!(err instanceof AiServiceError) || options.signal?.aborted) throw err;
        }
      }
      if (answer.notFound && !summaryMode && budget.remaining > 0 && !options.signal?.aborted) {
        // A strong exact-ID match can be recovered by quoting its source.
        // For other rejected drafts the first search might have found the wrong topic.
        const exactEvidence = retrieval.confidence === 'high' && retrieval.debug.matchedIdentifier === true;
        retrieval = await retrySearch(retrieval, !exactEvidence || answer.dropped.length === 0);
        if (!options.signal?.aborted) {
          llmCalls++;
          try {
            const recovered = await recoverAnswerFromExcerpts(searchQuestion, retrieval.passages, history, { signal: options.signal, budget });
            if (recovered) {
              console.info('[answer] recovered a cited source excerpt');
              answer = recovered;
            }
          } catch (err) {
            if (!(err instanceof AiServiceError) || options.signal?.aborted) throw err;
            console.info('[answer] excerpt recovery provider unavailable');
          }
        }
      }
      ({ content, sources, notFound, followUps } = answer);
      // Only where completeness matters: an answer that is a list, or a figure it counted or added up.
      // A figure copied from a passage ("18 days") is complete as stated, however long the documents.
      // A count question still gets the note unless its figure was copied whole from a stated value
      // with a unit ("18 days"): a count the model made of items it saw may look copied by chance.
      const statedMeasure = /\*{0,2}\d[\d,.]*\*{0,2}\s*(?:days?|weeks?|months?|years?|hours?|%|percent)\b/i.test(content);
      const isListOrCount =
        /^\s*(?:[-*•]|\d+[.)])\s/m.test(content) ||
        Boolean(answer.derived) ||
        (/\b(?:how many|number of|in total|total)\b/i.test(searchQuestion) && !statedMeasure);
      if (!notFound && retrieval.coverage === 'partial' && isListOrCount) {
        content +=
          '\n\n_This may not include every item: the documents are long, so only the most relevant sections were read. Select a single document, or ask about one section, for a complete count._';
      }
    }
  } else {
    content = 'Upload a document so I can look that up for you.';
    notFound = false;
    options.onDelta?.(content);
  }
  if (options.signal?.aborted) throw new ChatError(499, 'Request was cancelled', 'cancelled');
  if (retrieval?.debug.reason === 'named document outside scope') {
    content = 'Your question names a document outside the current selection. Select all the documents named in your question and try again.';
    notFound = false;
    options.onDelta?.(content);
  }
  const summary = retrieval?.summaryCoverage;
  if (summary) {
    const reasons: string[] = [];
    if (summary.passagesRead < summary.totalPassages) {
      reasons.push(`The summary used ${summary.passagesRead} of ${summary.totalPassages} indexed passages, sampled across the document to fit the input limit.`);
    }
    if (summary.unindexedPages > 0) {
      reasons.push(summary.unindexedPages === 1
        ? 'One page had no searchable text.'
        : `${summary.unindexedPages} pages had no searchable text.`);
    }
    if (reasons.length > 0) content += `\n\n**Coverage is incomplete.** ${reasons.join(' ')}`;
  }

  const nearest = !retrieval ? [] : retrieval.notFound ? retrieval.closestMatches : retrieval.passages.slice(0, 3);
  const closestMatches = notFound && nearest.length > 0 ? nearest.map(toSource) : undefined;

  const now = Date.now();
  const message: AssistantMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    content,
    sources,
    notFound,
    ...(closestMatches ? { closestMatches } : {}),
    ...(followUps.length > 0 ? { followUps } : {}),
    createdAt: now + 1,
  };
  const payload: StoredCitationsPayload = {
    sources,
    notFound,
    route,
    ...(libraryFilenames?.length ? { libraryFilenames } : {}),
    ...(closestMatches ? { closestMatches } : {}),
    ...(followUps.length > 0 ? { followUps } : {}),
  };

  withTransaction(() => {
    // A document this answer used may have been deleted or replaced while it was being written,
    // or the history cleared: saving it would bring deleted content back. Checked inside the
    // write transaction, so a delete cannot slip in between the check and the insert.
    const inputs = summary && retrieval ? retrieval.passages : [...sources, ...(closestMatches ?? [])];
    const used = [...new Set(inputs.map((s) => s.documentId))];
    // A document being re-indexed still exists (and stays live until its new index is written).
    const gone = used.filter((id) => !db.prepare('SELECT 1 FROM documents WHERE id = ? AND user_id = ?').get(id, userId));
    const clearedAt = (db.prepare('SELECT history_cleared_at FROM users WHERE id = ?').get(userId) as { history_cleared_at: number } | undefined)
      ?.history_cleared_at ?? 0;
    const findMessage = db.prepare('SELECT 1 FROM messages WHERE id = ? AND user_id = ?');
    const historyRemoved = llmCalls > 0 && history.some((turn) => !findMessage.get(turn.id, userId));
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

  console.log(
    `[chat] answered in ${Date.now() - started}ms (llm=${llmCalls}, notFound=${notFound}, sources=${sources.length}, ` +
      `intent=${intent.kind}, confidence=${retrieval?.confidence ?? '-'}, route=${route})`,
  );
  return message;
}

/** Validation, AI-key and concurrency checks shared by both endpoints. */
function prepare(req: Request): { userId: string; question: string; documentIds?: string[] } {
  const parsed = chatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new ChatError(400, parsed.error.issues[0]?.message ?? 'Invalid input', 'invalid');
  }
  const missing = missingAiKeys();
  if (missing.length > 0) {
    throw new ChatError(
      503,
      `Chat is disabled: the server is missing ${missing.join(' and ')}. Add ${missing.length > 1 ? 'them' : 'it'} to .env and restart.`,
      'missing_key',
    );
  }
  const userId = req.userId!;
  if (inFlight.has(userId)) {
    throw new ChatError(409, 'Please wait for the current answer to finish.', 'busy_user');
  }
  return { userId, ...parsed.data };
}

function logFailure(err: unknown, e: ChatError): void {
  // Code, status and error type only: a provider's message can quote the prompt (logs carry no document text).
  if (e.status >= 500 || e.code.startsWith('ai_')) console.error(`[chat] ${e.code} ${e.status} ${err instanceof Error ? err.name : typeof err}`);
}

router.use(requireAuth);

/** JSON endpoint: the whole answer in one response (API clients, eval). */
router.post('/', async (req: Request, res: Response) => {
  let userId: string | null = null;
  try {
    const input = prepare(req);
    userId = input.userId;
    inFlight.add(userId);
    const message = await answerTurn(input.userId, input.question, input.documentIds, {});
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
 *   event: delta  data: {"text": "..."}            draft text as the model writes it
 *   event: final  data: {"message": {...}}         grounded answer: replaces the draft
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
    const message = await answerTurn(userId, input.question, input.documentIds, {
      signal: controller.signal,
      onDelta: (text) => send('delta', { text }),
    });
    send('final', { message });
  } catch (err) {
    if (controller.signal.aborted) {
      console.log('[chat] client disconnected; answer cancelled and not saved');
    } else {
      const e = toChatError(err);
      logFailure(err, e);
      send('error', { error: e.message, code: e.code, status: e.status });
    }
  } finally {
    finished = true;
    clearInterval(heartbeat);
    inFlight.delete(userId);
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
        ...(parsed.followUps ? { followUps: parsed.followUps } : {}),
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
