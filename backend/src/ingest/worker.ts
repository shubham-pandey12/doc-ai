import { EMBED_SPACE, db, retryFileDeletions } from '../db.js';
import { aiStatus } from '../config.js';
import { CHUNKER_VERSION } from './chunk.js';
import { UserFacingError } from './extract.js';
import { JobLostError, processDocument } from './process.js';
import { logger } from '../logger.js';

/**
 * Durable ingestion queue backed by the documents table. Jobs survive restarts, transient
 * failures (rate limits, overloaded models, network) are retried with backoff, and permanent
 * failures (unreadable or scanned files) fail immediately with a user-facing message.
 */

const CONCURRENCY = 2;
const MAX_ATTEMPTS = 4;
const POLL_MS = 2000;
const BACKOFF_MS = [5_000, 30_000, 120_000];
/**
 * A job whose run has not reported in for this long is assumed lost (hung call, crashed handler)
 * and re-queued. Runs report every HEARTBEAT_MS, so a slow but healthy job is never reclaimed.
 */
const STALE_MS = 10 * 60_000;
const HEARTBEAT_MS = 60_000;

let active = 0;
let timer: NodeJS.Timeout | null = null;

function isTransient(err: unknown): boolean {
  if (err instanceof UserFacingError) return false;
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500;
  // No HTTP status: network errors, timeouts and the like.
  return true;
}

/** Re-check at least this often while a quota is used up (the provider's hint can be many hours). */
const QUOTA_RECHECK_MS = 60 * 60_000;

/**
 * A used-up daily embedding quota is not the document's fault: the job waits for it
 * and does not use up its attempts. Returns how long to wait, or null if this is not a quota error.
 */
export function quotaWaitMs(err: unknown): number | null {
  const isQuota = (err as { status?: number })?.status === 429 && /PerDay|per day|quota/i.test(String((err as Error)?.message));
  if (!isQuota) return null;
  const hint = /"retryDelay":"(\d+)s"/.exec(String((err as Error)?.message));
  return Math.min(QUOTA_RECHECK_MS, hint ? Number(hint[1]) * 1000 : QUOTA_RECHECK_MS);
}

function claimNext(): { id: string; attempts: number } | undefined {
  return db
    .prepare(
      `UPDATE documents
       SET status = 'processing', attempts = attempts + 1, updated_at = ?
       WHERE id = (
         SELECT id FROM documents
         WHERE status = 'queued' AND next_attempt_at <= ?
         ORDER BY created_at LIMIT 1
       )
       RETURNING id, attempts`,
    )
    .get(Date.now(), Date.now()) as { id: string; attempts: number } | undefined;
}

async function run(job: { id: string; attempts: number }): Promise<void> {
  // Every status write below is guarded by "attempts = this run's claim": a run whose job was
  // taken over never overwrites the newer run's state.
  const heartbeat = setInterval(() => {
    db.prepare("UPDATE documents SET updated_at = ? WHERE id = ? AND status = 'processing' AND attempts = ?").run(
      Date.now(),
      job.id,
      job.attempts,
    );
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    await processDocument(job.id, job.attempts);
  } catch (err) {
    if (err instanceof JobLostError) {
      logger.warn('worker', `${err.message}; stopping this run`);
      return;
    }
    const quotaWait = quotaWaitMs(err);
    if (quotaWait !== null) {
      logger.warn('worker', `document ${job.id}: AI quota used up, waiting ${Math.round(quotaWait / 60_000)} min (attempt not counted)`);
      db.prepare(
        "UPDATE documents SET status = 'queued', attempts = attempts - 1, next_attempt_at = ?, error = NULL WHERE id = ? AND status = 'processing' AND attempts = ?",
      ).run(Date.now() + quotaWait, job.id, job.attempts);
      return;
    }
    const transient = isTransient(err);
    if (transient && job.attempts < MAX_ATTEMPTS) {
      const delay = BACKOFF_MS[Math.min(job.attempts - 1, BACKOFF_MS.length - 1)]!;
      logger.warn('worker', `document ${job.id} attempt ${job.attempts} failed, retrying in ${delay / 1000}s`);
      db.prepare(
        "UPDATE documents SET status = 'queued', next_attempt_at = ?, error = NULL WHERE id = ? AND status = 'processing' AND attempts = ?",
      ).run(Date.now() + delay, job.id, job.attempts);
      return;
    }
    const base =
      err instanceof UserFacingError
        ? err.message
        : 'The AI service failed repeatedly while processing this file. Please retry later.';
    const staged = db.prepare('SELECT replaces_id FROM documents WHERE id = ?').get(job.id) as { replaces_id: string | null } | undefined;
    const message = staged?.replaces_id ? `${base} The previous version is still in use.` : base;
    logger.error('worker', `document ${job.id} failed permanently`);
    db.prepare("UPDATE documents SET status = 'failed', error = ? WHERE id = ? AND status = 'processing' AND attempts = ?").run(
      message,
      job.id,
      job.attempts,
    );
  } finally {
    clearInterval(heartbeat);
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
    logger.warn('worker', `reaped stale jobs: requeued=${r.changes} failed=${f.changes}`);
  }
}

function pump(): void {
  if (!aiStatus.embeddings) return;
  reapStale();
  while (active < CONCURRENCY) {
    const job = claimNext();
    if (!job) break;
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
    logger.info('worker', `resumed ${resumed.changes} and re-indexing ${stale.changes} document(s)`);
  }

  void retryFileDeletions();
  setInterval(() => void retryFileDeletions(), 10 * 60_000).unref();
  timer = setInterval(pump, POLL_MS);
  timer.unref();
  pump();
}
