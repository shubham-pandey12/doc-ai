import { logger } from './logger.js';

/**
 * Counts AI provider requests per model and purpose per day (UTC), so the log shows where a quota
 * goes: "[usage] gemini-3.5-flash-lite answer: 14 today". In memory only; model names and counts,
 * never content.
 */
const counts = new Map<string, number>();
let day = '';

type UsagePurpose = 'answer' | 'embed';

export function countRequest(model: string, purpose: UsagePurpose): number {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    counts.clear();
    day = today;
  }
  const key = `${model} ${purpose}`;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  logger.info('usage', `${key}: ${n} today`);
  return n;
}

/** Today's counts by "model purpose". */
export function usageToday(): Record<string, number> {
  return Object.fromEntries(counts);
}
