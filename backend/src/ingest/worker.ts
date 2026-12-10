import { EMBED_SPACE, db } from '../db.js';
import { aiStatus } from '../config.js';
import { CHUNKER_VERSION } from './chunk.js';
import { UserFacingError } from './extract.js';
import { processDocument } from './process.js';

/**
 * Durable ingestion queue backed by the documents table. Jobs survive restarts, transient
 * failures (rate limits, overloaded models, network) are retried with backoff, and permanent
 * failures (unreadable or scanned files) fail immediately with a user-facing message.
 */

const CONCURRENCY = 2;
const MAX_ATTEMPTS = 4;
const POLL_MS = 2000;
const BACKOFF_MS = [5_000, 30_000, 120_000];
/** A job 'processing' longer than this is assumed lost (hung call, crashed handler) and re-queued. */
const STALE_MS = 10 * 60_000;

let active = 0;
let timer: NodeJS.Timeout | null = null;

function isTransient(err: unknown): boolean {
  if (err instanceof UserFacingError) return false;
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500;
  // No HTTP status: network errors, timeouts and the like.
  return true;
}

function claimNext(): { id: string; filename: string; attempts: number } | undefined {
  return db
    .prepare(
      `UPDATE documents
       SET status = 'processing', attempts = attempts + 1, updated_at = ?
       WHERE id = (
         SELECT id FROM documents
         WHERE status = 'queued' AND next_attempt_at <= ?
         ORDER BY created_at LIMIT 1
       )
       RETURNING id, filename, attempts`,
    )
    .get(Date.now(), Date.now()) as { id: string; filename: string; attempts: number } | undefined;
}

async function run(job: { id: string; filename: string; attempts: number }): Promise<void> {
  try {
    await processDocument(job.id);
  } catch (err) {
    const transient = isTransient(err);
    if (transient && job.attempts < MAX_ATTEMPTS) {
      const delay = BACKOFF_MS[Math.min(job.attempts - 1, BACKOFF_MS.length - 1)]!;
      console.warn(`[worker] ${job.filename} attempt ${job.attempts} failed, retrying in ${delay / 1000}s:`, (err as Error).message);
      db.prepare(
        "UPDATE documents SET status = 'queued', next_attempt_at = ?, error = NULL WHERE id = ? AND status = 'processing'",
      ).run(Date.now() + delay, job.id);
      return;
    }
    const message =
      err instanceof UserFacingError
        ? err.message
        : 'The AI service failed repeatedly while processing this file. Please retry later.';
    console.error(`[worker] ${job.filename} failed permanently:`, err);
    db.prepare("UPDATE documents SET status = 'failed', error = ? WHERE id = ? AND status = 'processing'").run(
      message,
      job.id,
    );
  }
}

function reapStale(): void {
  const r = db
    .prepare(
      `UPDATE documents SET status = 'queued', next_attempt_at = 0
       WHERE status = 'processing' AND updated_at < ? AND attempts < ?`,
    )
    .run(Date.now() - STALE_MS, MAX_ATTEMPTS);
  const f = db
    .prepare(
      `UPDATE documents SET status = 'failed', error = 'Processing timed out repeatedly. Please retry later.'
       WHERE status = 'processing' AND updated_at < ? AND attempts >= ?`,
    )
    .run(Date.now() - STALE_MS, MAX_ATTEMPTS);
  if (Number(r.changes) + Number(f.changes) > 0) {
    console.warn(`[worker] reaped stale jobs: requeued=${r.changes} failed=${f.changes}`);
  }
}

function pump(): void {
  if (!aiStatus.embeddings) return;
  reapStale();
  while (active < CONCURRENCY) {
    const job = claimNext();
    if (!job) return;
    active++;
    void run(job).finally(() => {
      active--;
      pump();
    });
  }
}

/** Wake the worker now (e.g. right after an upload) instead of waiting for the next poll. */
export function kickWorker(): void {
  setImmediate(pump);
}

export function startWorker(): void {
  // Jobs that were mid-flight when the server stopped are resumed, not failed.
  const resumed = db.prepare("UPDATE documents SET status = 'queued', next_attempt_at = 0 WHERE status = 'processing'").run();
  // Documents indexed by an older chunker or a different embedding model are re-indexed.
  const stale = db
    .prepare(
      `UPDATE documents SET status = 'queued', attempts = 0, next_attempt_at = 0
       WHERE status = 'ready' AND (chunker_version IS NOT ? OR embed_space IS NOT ?)`,
    )
    .run(CHUNKER_VERSION, EMBED_SPACE);
  if (Number(resumed.changes) + Number(stale.changes) > 0) {
    console.log(`[worker] resumed ${resumed.changes} and re-indexing ${stale.changes} document(s)`);
  }

  timer = setInterval(pump, POLL_MS);
  timer.unref();
  pump();
}
