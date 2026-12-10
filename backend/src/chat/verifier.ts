import { config } from '../config.js';
import { LocalPairModel, softmax } from './local-models.js';

/**
 * Claim verifier: a local natural-language-inference model (DeBERTa-v3 xsmall, ONNX, 8-bit) that
 * reads each answer sentence against the passages it cites and flags sentences the passages
 * CONTRADICT — the kind of error number matching cannot see ("the Provider owns the deliverables"
 * when the contract says the Client does).
 *
 * It only removes clear contradictions; it never requires proof of entailment, because small NLI
 * models often miss correct claims that need context outside the passage (a name in the document
 * title) or table reading. Measured on hand-written checks: contradictions 0.80–1.00, correct claims
 * at most 0.26, 16 pairs in ~160 ms. If the model is unavailable the other grounding checks still apply.
 */
const verifier = new LocalPairModel('verifier', () => config.VERIFIER_MODEL, () => config.VERIFIER !== 'off');

export const warmUpVerifier = () => verifier.warmUp();
export const verifierStatus = () => verifier.status();

export interface Claim {
  sentence: string;
  passages: string[];
}

/**
 * For each claim, whether a cited passage clearly contradicts it (and none supports it).
 * Returns null when verification could not run.
 */
export async function findContradictions(claims: Claim[], timeoutMs = 3000): Promise<boolean[] | null> {
  const pairs: [string, string][] = [];
  const owner: number[] = [];
  claims.forEach((c, i) =>
    c.passages.forEach((p) => {
      pairs.push([p, c.sentence]);
      owner.push(i);
    }),
  );
  if (pairs.length === 0) return claims.map(() => false);

  const result = await verifier.score(pairs, timeoutMs);
  if (!result) return null;
  const iContra = result.labels.findIndex((l) => l.startsWith('contra'));
  const iEntail = result.labels.findIndex((l) => l.startsWith('entail'));
  if (iContra < 0 || iEntail < 0) {
    console.warn('[verifier] model has no contradiction/entailment labels; skipping');
    return null;
  }

  const contradicted = claims.map(() => false);
  const supported = claims.map(() => false);
  result.rows.forEach((row, k) => {
    const p = softmax(row);
    if (p[iContra]! >= config.CONTRADICTION_THRESHOLD) contradicted[owner[k]!] = true;
    if (p[iEntail]! >= 0.5) supported[owner[k]!] = true;
  });
  return contradicted.map((c, i) => c && !supported[i]);
}
