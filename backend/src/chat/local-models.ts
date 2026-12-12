import path from 'node:path';
import { config } from '../config.js';
import { DATA_DIR } from '../db.js';
import { logger } from '../logger.js';

/**
 * Loads and runs small local cross-encoder models (ONNX, 8-bit, CPU), used by the reranker:
 * (text A, text B) pair → one row of logits per pair.
 *
 * Models load lazily, once, in the background (warm-up at startup). A load failure (offline first
 * run, unsupported platform) is logged and retried after a cool-down; callers fall back to working
 * without the model. Every call has a timeout so a slow CPU can never hold up an answer.
 */

const MAX_TOKENS = 512;
const BATCH = 16;
const RETRY_LOAD_AFTER_MS = 5 * 60_000;

export class LocalPairModel {
  private loading: ReturnType<LocalPairModel['load']> | null = null;
  private failedAt = 0;
  private lastError: string | null = null;

  constructor(
    private readonly label: string,
    private readonly modelName: () => string,
    private readonly enabled: () => boolean,
  ) {}

  private loaded = false;

  private async load() {
    const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import('@huggingface/transformers');
    env.cacheDir = config.MODELS_DIR ? path.resolve(config.MODELS_DIR) : path.join(DATA_DIR, 'models');
    env.allowLocalModels = false;
    const started = Date.now();
    const name = this.modelName();
    const [tokenizer, model] = await Promise.all([
      AutoTokenizer.from_pretrained(name),
      AutoModelForSequenceClassification.from_pretrained(name, {
        dtype: 'q8',
        // The default (all cores) is slower and very uneven on hybrid CPUs; see RERANKER_THREADS.
        session_options: { intraOpNumThreads: config.RERANKER_THREADS, interOpNumThreads: 1 },
      }),
    ]);
    const modelConfig = model.config as typeof model.config & { id2label?: Record<string, string> };
    const id2label = modelConfig?.id2label ?? {};
    const labels = Object.keys(id2label)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => String(id2label[k]).toLowerCase());
    logger.info(this.label, `${name} ready in ${Date.now() - started}ms`);
    this.loaded = true;
    this.failedAt = 0;
    this.lastError = null;
    return { tokenizer, model, labels };
  }

  private get() {
    if (!this.enabled()) return null;
    if (!this.loading) {
      if (this.failedAt && Date.now() - this.failedAt < RETRY_LOAD_AFTER_MS) return null;
      this.loading = this.load().catch((err) => {
        this.failedAt = Date.now();
        this.lastError = (err as Error).message;
        this.loading = null;
        logger.warn(this.label, `unavailable: ${this.lastError}`);
        throw err;
      });
    }
    return this.loading;
  }

  warmUp(): void {
    this.get()?.catch(() => {});
  }

  /** off: disabled in .env · loading: downloading or starting · ready · failed: answers work without it. */
  status(): { enabled: boolean; state: 'off' | 'loading' | 'ready' | 'failed'; ready: boolean; error: string | null } {
    const state = !this.enabled() ? 'off' : this.loaded ? 'ready' : this.loading ? 'loading' : this.failedAt ? 'failed' : 'loading';
    return { enabled: this.enabled(), state, ready: state === 'ready', error: this.lastError };
  }

  /**
   * Logit rows for each (a, b) pair plus the model's label names, or null when the model is off,
   * unavailable, failed, or slower than timeoutMs.
   */
  async score(pairs: [string, string][], timeoutMs: number): Promise<{ rows: number[][]; labels: string[] } | null> {
    if (pairs.length === 0) return { rows: [], labels: [] };
    const pending = this.get();
    if (!pending) return null;

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const work = (async () => {
      const { tokenizer, model, labels } = await pending;
      const rows: number[][] = [];
      for (let i = 0; i < pairs.length; i += BATCH) {
        const batch = pairs.slice(i, i + BATCH);
        const inputs = tokenizer(
          batch.map((p) => p[0]),
          { text_pair: batch.map((p) => p[1]), padding: true, truncation: true, max_length: MAX_TOKENS },
        );
        const logits: ArrayLike<number> = (await model(inputs)).logits.data;
        const data = Array.from(logits);
        const width = data.length / batch.length;
        for (let j = 0; j < batch.length; j++) rows.push(data.slice(j * width, (j + 1) * width));
      }
      return { rows, labels };
    })().catch((err) => {
      logger.warn(this.label, 'scoring failed:', (err as Error).message);
      return null;
    });

    try {
      const result = await Promise.race([work, timeout]);
      if (result === null) logger.warn(this.label, 'skipped (timeout or error)');
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
}
