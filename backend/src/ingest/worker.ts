import { EMBED_SPACE, db, retryFileDeletions } from '../db.js';
import { aiStatus } from '../config.js';
import { AiServiceError } from '../llm.js';
import { CHUNKER_VERSION } from './chunk.js';
import { enrichDocument, enrichmentEnabled } from './enrich.js';
import { UserFacingError } from './extract.js';
import { JobLostError, processDocument } from './process.js';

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

/** Enrichment uses the answer model's quota, so it runs one document at a time, after ingestion. */
const ENRICH_MAX_ATTEMPTS = 4;
const ENRICH_BACKOFF_MS = [60_000, 10 * 60_000, 60 * 60_000];
const ENRICH_LEASE_MS = 10 * 60_000;

let active = 0;
let enriching = false;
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
 * A used-up quota (daily embedding or LLM limit) is not the document's fault: the job waits for it
 * and does not use up its attempts. Returns how long to wait, or null if this is not a quota error.
 */
export function quotaWaitMs(err: unknown): number | null {
  const isQuota =
    (err instanceof AiServiceError && err.kind === 'quota') ||
    ((err as { status?: number })?.status === 429 && /PerDay|per day|quota/i.test(String((err as Error)?.message)));
  if (!isQuota) return null;
  const hint = /"retryDelay":"(\d+)s"/.exec(String((err as Error)?.message));
  return Math.min(QUOTA_RECHECK_MS, hint ? Number(hint[1]) * 1000 : QUOTA_RECHECK_MS);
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
      console.warn(`[worker] ${err.message}; stopping this run`);
      return;
    }
    const quotaWait = quotaWaitMs(err);
    if (quotaWait !== null) {
      console.warn(`[worker] document ${job.id}: AI quota used up, waiting ${Math.round(quotaWait / 60_000)} min (attempt not counted)`);
      db.prepare(
        "UPDATE documents SET status = 'queued', attempts = attempts - 1, next_attempt_at = ?, error = NULL WHERE id = ? AND status = 'processing' AND attempts = ?",
      ).run(Date.now() + quotaWait, job.id, job.attempts);
      return;
    }
    const transient = isTransient(err);
    if (transient && job.attempts < MAX_ATTEMPTS) {
      const delay = BACKOFF_MS[Math.min(job.attempts - 1, BACKOFF_MS.length - 1)]!;
      console.warn(`[worker] document ${job.id} attempt ${job.attempts} failed, retrying in ${delay / 1000}s:`, (err as Error).message);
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
    console.error(`[worker] document ${job.id} failed permanently:`, (err as Error)?.message ?? 'unknown error');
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
    console.warn(`[worker] reaped stale jobs: requeued=${r.changes} failed=${f.changes}`);
  }
}

function claimEnrichment(): { id: string; filename: string; enrich_attempts: number } | undefined {
  const now = Date.now();
  return db
    .prepare(
      `UPDATE documents
       SET enrichment = 'running', enrich_attempts = enrich_attempts + 1, next_enrich_at = ?
       WHERE id = (
         SELECT id FROM documents
         WHERE status = 'ready' AND (
           (enrichment = 'pending' AND next_enrich_at <= ?) OR
           -- A lease that ran out: the process died or the call hung.
           (enrichment = 'running' AND next_enrich_at <= ?)
         )
         ORDER BY created_at LIMIT 1
       )
       RETURNING id, filename, enrich_attempts`,
    )
    .get(now + ENRICH_LEASE_MS, now, now) as { id: string; filename: string; enrich_attempts: number } | undefined;
}

async function runEnrichment(job: { id: string; filename: string; enrich_attempts: number }): Promise<void> {
  try {
    const done = await enrichDocument(job.id);
    if (!done) {
      // Replaced or re-indexed meanwhile: its new version gets its own enrichment.
      db.prepare("UPDATE documents SET enrichment = 'pending', next_enrich_at = 0 WHERE id = ? AND enrichment = 'running'").run(job.id);
    }
  } catch (err) {
    const quotaWait = quotaWaitMs(err);
    if (quotaWait !== null) {
      console.warn(`[enrich] document ${job.id}: AI quota used up, waiting ${Math.round(quotaWait / 60_000)} min (attempt not counted)`);
      db.prepare(
        "UPDATE documents SET enrichment = 'pending', enrich_attempts = enrich_attempts - 1, next_enrich_at = ? WHERE id = ? AND enrichment = 'running'",
      ).run(Date.now() + quotaWait, job.id);
      return;
    }
    const giveUp = job.enrich_attempts >= ENRICH_MAX_ATTEMPTS;
    const delay = ENRICH_BACKOFF_MS[Math.min(job.enrich_attempts - 1, ENRICH_BACKOFF_MS.length - 1)]!;
    console.warn(
      `[enrich] document ${job.id} attempt ${job.enrich_attempts} failed${giveUp ? ', giving up (the document stays searchable)' : `, retrying in ${delay / 60_000} min`}:`,
      (err as Error).message,
    );
    db.prepare(
      "UPDATE documents SET enrichment = ?, next_enrich_at = ? WHERE id = ? AND enrichment = 'running'",
    ).run(giveUp ? 'failed' : 'pending', Date.now() + delay, job.id);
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
  // Enrichment only when no upload is waiting to be indexed: new documents become searchable first.
  if (active === 0 && !enriching && enrichmentEnabled() && aiStatus.answers) {
    const job = claimEnrichment();
    if (!job) return;
    enriching = true;
    void runEnrichment(job).finally(() => {
      enriching = false;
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
  // Turning enrichment on (or a restart mid-enrichment) queues the documents that lack it.
  if (enrichmentEnabled()) {
    db.prepare(
      "UPDATE documents SET enrichment = 'pending', next_enrich_at = 0 WHERE status = 'ready' AND enrichment IN ('none', 'running')",
    ).run();
  }
  if (Number(resumed.changes) + Number(stale.changes) > 0) {
    console.log(`[worker] resumed ${resumed.changes} and re-indexing ${stale.changes} document(s)`);
  }

  void retryFileDeletions();
  setInterval(() => void retryFileDeletions(), 10 * 60_000).unref();
  timer = setInterval(pump, POLL_MS);
  timer.unref();
  pump();
}
