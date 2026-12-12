import { countRequest } from './usage.js';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { aiStatus, config } from './config.js';

/**
 * One place for LLM calls. Callers get a stream of text deltas (or the full text) and, on
 * failure, an AiServiceError whose `kind` tells the API what to tell the user:
 *   quota   – the provider's daily/plan quota is used up (retrying now is pointless)
 *   busy    – rate-limited or overloaded on every model we tried
 *   timeout – no answer in time
 *   failed  – anything else
 *
 * Failure policy (fail fast, spend no quota on hopeless retries):
 *   daily quota or per-minute 429 on a model → move to the next model at once (quotas are per model)
 *   503 overloaded → one short retry on the same model, then the next model
 *   other 4xx      → stop
 * A fallback is only possible before any text has been streamed to the user.
 */

export type AiErrorKind = 'quota' | 'busy' | 'timeout' | 'too_long' | 'failed';

/**
 * A 400 caused by what we sent (input over the model's limit), not by the model: every other model
 * would refuse it too, so trying them only wastes time and quota.
 */
export const OUR_REQUEST_TOO_LONG =
  /(?:input|prompt)\b[^.]{0,40}\b(?:too long|tokens?\b[^.]{0,40}\b(?:exceeds?|maximum|limit))|input token count|request payload size|too many (?:input )?tokens|prompt is too long/i;
/** Anthropic reports an empty balance as a 400, not a 429. */
const BILLING = /credit balance|billing|insufficient (?:funds|credit)|quota/i;

export class AiServiceError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'AiServiceError';
  }
}

export interface GenerateTextInput {
  system: string;
  prompt: string;
  maxTokens: number;
  /** Caller-side cancellation, e.g. the user closed the page. */
  signal?: AbortSignal;
  /** Called when the model stopped because it hit maxTokens: the text is incomplete. */
  onTruncated?: () => void;
  /** Shared by all model steps for one chat turn. */
  budget?: { remaining: number };
  /** Optional per-step cap for work that should leave budget for the answer. */
  requestLimit?: number;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const OVERLOAD_RETRY_DELAY_MS = 600;
/**
 * A model that has sent nothing after this long is treated as stalled and the next model is tried.
 * (Seen in practice: an overloaded model accepts the request and then never answers.)
 */
const FIRST_TOKEN_TIMEOUT_MS = 12_000;
// Gemini 3.x thinking tokens count toward maxOutputTokens; keep headroom even at MINIMAL.
const GEMINI_THINKING_HEADROOM = 1024;

let anthropic: Anthropic | null = null;
let gemini: GoogleGenAI | null = null;

const statusOf = (err: unknown) => (err as { status?: number })?.status;
const messageOf = (err: unknown) => String((err as { message?: string })?.message ?? err);

/** 429s that won't clear for a long time (daily / plan quota), as opposed to a per-minute burst. */
function isLongQuota(err: unknown): boolean {
  if (statusOf(err) !== 429) return false;
  const msg = messageOf(err);
  if (/PerDay|per day|billing/i.test(msg)) return true;
  const delay = msg.match(/"retryDelay":"(\d+)s"/);
  return Boolean(delay && Number(delay[1]) > 120);
}

/**
 * Per-model cooldown (circuit breaker). A model whose quota is used up is skipped until the
 * provider's retry time (capped at 1h); a stalled or failing model is skipped for a minute. Once
 * every model is cooling down, calls fail at once instead of waiting on each model again.
 */
const STALL_COOLDOWN_MS = 60_000;
const MAX_QUOTA_COOLDOWN_MS = 60 * 60_000;
const cooldowns = new Map<string, { until: number; kind: AiErrorKind }>();
/** Models that rejected the thinking-level setting: they are called without it from then on. */
const noThinkingConfig = new Set<string>();

function coolDown(model: string, kind: AiErrorKind, ms: number): void {
  cooldowns.set(model, { until: Date.now() + ms, kind });
}

function quotaCooldownMs(err: unknown): number {
  const delay = /"retryDelay":"(\d+)s"/.exec(messageOf(err));
  return Math.min(MAX_QUOTA_COOLDOWN_MS, delay ? Number(delay[1]) * 1000 : MAX_QUOTA_COOLDOWN_MS);
}

function geminiModels(): string[] {
  const list = [config.GEMINI_CHAT_MODEL, ...config.GEMINI_FALLBACK_MODELS.split(',')]
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

function abortError(signal: AbortSignal): AiServiceError {
  const reason: unknown = signal.reason;
  return reason instanceof AiServiceError ? reason : new AiServiceError('failed', 'Request was cancelled', reason);
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(abortError(signal));
      },
      { once: true },
    );
  });

/** The most provider requests one answer may make, retries and fallback models included. */
export const MAX_REQUESTS_PER_ANSWER = 3;

async function* streamGemini(input: GenerateTextInput, signal: AbortSignal): AsyncGenerator<string> {
  gemini ??= new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  let sawQuota = false;
  let lastError: unknown;

  const now = Date.now();
  const models = geminiModels();
  const available = models.filter((m) => (cooldowns.get(m)?.until ?? 0) <= now);
  if (available.length === 0) {
    const kinds = models.map((m) => cooldowns.get(m)!.kind);
    const kind: AiErrorKind = kinds.includes('quota') ? 'quota' : 'busy';
    throw new AiServiceError(kind, 'Every model is cooling down after recent failures');
  }

  const budget = input.budget ?? { remaining: MAX_REQUESTS_PER_ANSWER };
  let stepRemaining = input.requestLimit ?? MAX_REQUESTS_PER_ANSWER;
  models: for (const model of available) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (signal.aborted) throw abortError(signal);
      if (budget.remaining <= 0) {
        console.warn(`[llm] request cap reached (${MAX_REQUESTS_PER_ANSWER}) for this answer`);
        break models;
      }
      if (stepRemaining <= 0) break models;
      budget.remaining--;
      stepRemaining--;
      countRequest(model, 'answer');
      let emitted = false;
      // Per-attempt signal: aborted by the caller/overall timeout, or by the first-token timer.
      const attempt$ = new AbortController();
      const forward = () => attempt$.abort(signal.reason);
      signal.addEventListener('abort', forward, { once: true });
      const stallTimer = setTimeout(
        () => attempt$.abort(new AiServiceError('busy', `${model} sent nothing for ${FIRST_TOKEN_TIMEOUT_MS / 1000}s`)),
        FIRST_TOKEN_TIMEOUT_MS,
      );
      try {
        const stream = await gemini.models.generateContentStream({
          model,
          contents: input.prompt,
          config: {
            systemInstruction: input.system,
            maxOutputTokens: input.maxTokens + GEMINI_THINKING_HEADROOM,
            temperature: 0,
            ...(noThinkingConfig.has(model) ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
            abortSignal: attempt$.signal,
          },
        });
        for await (const chunk of stream) {
          if (chunk.candidates?.[0]?.finishReason === 'MAX_TOKENS') input.onTruncated?.();
          const text = chunk.text;
          if (text) {
            if (!emitted) clearTimeout(stallTimer);
            emitted = true;
            yield text;
          }
        }
        if (emitted) {
          cooldowns.delete(model);
          return;
        }
        // Empty output (e.g. the budget went to thinking) is a failure, never a silent "not found".
        lastError = new Error(`Gemini ${model} returned no text`);
        break;
      } catch (err) {
        if (signal.aborted) throw abortError(signal);
        // Text already reached the user: switching models now would produce a spliced answer.
        if (emitted) throw new AiServiceError('failed', 'The answer was interrupted', err);
        if (attempt$.signal.aborted) {
          console.warn(`[llm] ${model}: no response in ${FIRST_TOKEN_TIMEOUT_MS / 1000}s, trying next model`);
          coolDown(model, 'busy', STALL_COOLDOWN_MS);
          lastError = attempt$.signal.reason;
          break;
        }
        lastError = err;
        const status = statusOf(err);
        if (status === 429) {
          const longQuota = isLongQuota(err);
          sawQuota ||= longQuota;
          if (longQuota) coolDown(model, 'quota', quotaCooldownMs(err));
          console.warn(`[llm] ${model}: ${longQuota ? 'quota exhausted' : 'rate limited'}, trying next model`);
          break;
        }
        if (typeof status === 'number' && status >= 500) {
          if (attempt === 1 && budget.remaining > 0 && stepRemaining > 0) {
            console.warn(`[llm] ${model}: ${status}, retrying once`);
            await sleep(OVERLOAD_RETRY_DELAY_MS, signal);
            continue;
          }
          console.warn(`[llm] ${model}: ${status}, trying next model`);
          if (input.requestLimit !== 1) coolDown(model, 'busy', STALL_COOLDOWN_MS);
          break;
        }
        if (status === 400 && /thinking/i.test(messageOf(err)) && !noThinkingConfig.has(model)) {
          console.warn(`[llm] ${model}: rejects the thinking setting, retrying without it`);
          noThinkingConfig.add(model);
          attempt--;
          continue;
        }
        if (status === 400 && OUR_REQUEST_TOO_LONG.test(messageOf(err))) {
          throw new AiServiceError('too_long', `Request too long for ${model}`, err);
        }
        if (status === 400 || status === 404) {
          // The model itself is the problem (unsupported parameter, unknown or retired): try the next one.
          console.warn(`[llm] ${model}: ${status} ${messageOf(err)}; trying next model`);
          break;
        }
        throw new AiServiceError('failed', `Gemini request failed: ${messageOf(err)}`, err);
      } finally {
        clearTimeout(stallTimer);
        signal.removeEventListener('abort', forward);
      }
    }
  }

  if (sawQuota) throw new AiServiceError('quota', 'The AI provider quota is used up', lastError);
  if (lastError instanceof AiServiceError) throw lastError;
  const status = statusOf(lastError);
  const busy = status === 429 || (typeof status === 'number' && status >= 500);
  throw new AiServiceError(busy ? 'busy' : 'failed', messageOf(lastError), lastError);
}

async function* streamAnthropic(input: GenerateTextInput, signal: AbortSignal): AsyncGenerator<string> {
  anthropic ??= new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 1 });
  const budget = input.budget ?? { remaining: MAX_REQUESTS_PER_ANSWER };
  const maxRetries = Math.min(1, budget.remaining - 1, (input.requestLimit ?? MAX_REQUESTS_PER_ANSWER) - 1);
  if (maxRetries < 0) throw new AiServiceError('busy', 'The answer request budget was used');
  // Reserve an SDK retry, whose request count is not exposed by the stream.
  budget.remaining -= 1 + maxRetries;
  let emitted = false;
  try {
    countRequest(config.ANTHROPIC_MODEL, 'answer');
    const stream = anthropic.messages.stream(
      {
        model: config.ANTHROPIC_MODEL,
        max_tokens: input.maxTokens,
        system: input.system,
        messages: [{ role: 'user', content: input.prompt }],
      },
      { signal, maxRetries },
    );
    for await (const event of stream) {
      if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') input.onTruncated?.();
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta' && event.delta.text) {
        emitted = true;
        yield event.delta.text;
      }
    }
  } catch (err) {
    if (signal.aborted) throw abortError(signal);
    const status = statusOf(err);
    const msg = messageOf(err);
    const kind: AiErrorKind =
      status === 429
        ? isLongQuota(err) ? 'quota' : 'busy'
        : (status === 400 || status === 402 || status === 403) && BILLING.test(msg)
          ? 'quota'
          : status === 400 && OUR_REQUEST_TOO_LONG.test(msg)
            ? 'too_long'
            : typeof status === 'number' && status >= 500 || status === 529
              ? 'busy'
              : 'failed';
    throw new AiServiceError(emitted ? 'failed' : kind, `Claude request failed: ${messageOf(err)}`, err);
  }
  if (!emitted) throw new AiServiceError('failed', 'Claude returned no text');
}

/**
 * Test-only provider (NODE_ENV=test with AI_FAKE=1): answers with the first line of the first
 * passage, cited [1], streamed word by word, or the not-found reply when there is no passage.
 */
async function* streamFake(input: GenerateTextInput, signal: AbortSignal): AsyncGenerator<string> {
  // Test double: answers with the passage line that shares the most words with the question,
  // cited with that passage's number (a table's first line is its header row, never an answer).
  const question = /<question>([\s\S]*?)<\/question>/.exec(input.prompt)?.[1] ?? '';
  if (input.system.startsWith('You are a friendly, helpful assistant')) {
    // Agent test double: behaves like a model that reads the question and picks a tool.
    if (input.budget) input.budget.remaining--;
    const unescape = (t: string) => t.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const q = unescape(question).trim();
    const results = [...input.prompt.matchAll(/<tool_result>\n([\s\S]*?)\n<\/tool_result>/g)].map((m) => m[1]!);
    const lastCall = [...input.prompt.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/g)].at(-1)?.[1] ?? '';
    const say = async function* (text: string) {
      for (const word of text.split(/(?<= )/)) {
        if (signal.aborted) throw abortError(signal);
        await new Promise((r) => setTimeout(r, 2));
        yield word;
      }
    };
    const files = [...input.prompt.matchAll(/^- (.+?) \(ready(?:, selected)?\)$/gm)].map((m) => unescape(m[1]!));
    if (/^(?:hi|hello|hey|thanks?(?: you)?|good (?:morning|evening)|how are you\??)[\s!.?]*$/i.test(q)) {
      yield* say("Hello! I'm ready to help with your documents: ask me anything about them, or ask for a summary.");
      return;
    }
    if (/^(?:explain (?:in simple and easy way|that in simpler words)|summari[sz]e them|make it shorter)$/i.test(q)) {
      const prior = [...input.prompt.matchAll(/<assistant>([\s\S]*?)<\/assistant>/g)].map((m) => m[1]!).filter((t) => /\[\d+\]/.test(t)).at(-1);
      const ref = /<previous_answer_sources[^>]*>[\s\S]*?<passage id="(\d+)"/.exec(input.prompt)?.[1];
      if (prior && ref) {
        yield* say(`${unescape(prior).replace(/\s*\[\d+\]\.?\s*$/, '').replace(/\[\d+\]/g, '')} [${ref}].`);
        return;
      }
    }
    if (results.length === 0) {
      if (/<documents count="0 ready">/.test(input.prompt)) {
        yield* say('Upload a document so I can look that up for you.');
      } else if (/\b(?:documents?|files?)\b.*\b(?:have|uploaded)\b|^list my files/i.test(q)) {
        yield '<tool>{"name":"list_documents"}</tool>';
      } else if (/\b(?:summar|overview)/i.test(q)) {
        const named = files.find((f) => q.toLowerCase().includes(f.toLowerCase().replace(/\.[a-z]+$/, '').split(/[-_ ]/).pop()!)) ?? files[0] ?? '';
        yield `<tool>${JSON.stringify({ name: 'read_document', document: named })}</tool>`;
      } else {
        yield `<tool>${JSON.stringify({ name: 'search_documents', query: q })}</tool>`;
      }
      return;
    }
    if (lastCall.includes('list_documents')) {
      yield* say(`Here are your documents:\n\n${results.at(-1)}`);
      return;
    }
  }
  const common = new Set(['the', 'for', 'and', 'what', 'is', 'are', 'how', 'much', 'many', 'of', 'in', 'to', 'do', 'does', 'get']);
  const words = (t: string) => new Set((t.toLowerCase().match(/[a-z0-9$,]{2,}/g) ?? []).filter((w) => !common.has(w)));
  const q = words(question);
  const candidates: { l: string; id: string; w: Set<string> }[] = [];
  for (const m of input.prompt.matchAll(/<passage id="(\d+)"([^>]*)>\n([\s\S]*?)\n<\/passage>/g)) {
    const lines = /type="table"/.test(m[2]!) ? m[3]!.split('\n').slice(1) : m[3]!.split('\n');
    for (const l of lines) if (l.trim()) candidates.push({ l, id: m[1]!, w: words(l) });
  }
  // Rare question words count more (like a real model, "Datadog" beats "budget").
  const df = (w: string) => candidates.filter((c) => c.w.has(w)).length;
  let best: { l: string; id: string; score: number } | undefined;
  for (const c of candidates) {
    const score = [...c.w].filter((w) => q.has(w)).reduce((sum, w) => sum + 1 / df(w), 0);
    if (!best || score > best.score) best = { l: c.l, id: c.id, score };
  }
  // Like a real model, refuse when no line shares a word with the question.
  if (best && best.score === 0) best = undefined;
  // Like a real model, may suggest a next question: here, a question line the evidence itself contains.
  // (with the evidence sentence that follows it, as the real prompt asks).
  const qi = best ? candidates.findIndex((c) => c.l !== best!.l && /\?\s*$/.test(c.l)) : -1;
  const next = qi >= 0 && candidates[qi + 1]?.id === candidates[qi]!.id
    ? `${candidates[qi]!.l.trim()} [${candidates[qi]!.id}] "${candidates[qi + 1]!.l.trim()}"`
    : undefined;
  const answer = best
    ? `${best.l.replace(/[.\s]+$/, '')} [${best.id}].${next ? `\n\nFollow-up questions:\n- ${next}` : ''}`
    : "I couldn't find this in your documents.";
  for (const word of answer.split(/(?<= )/)) {
    if (signal.aborted) throw abortError(signal);
    await new Promise((r) => setTimeout(r, 2));
    yield word;
  }
}

/** Streams the model's text. Ends with the full text, or throws an AiServiceError. */
export async function* streamText(input: GenerateTextInput): AsyncGenerator<string> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new AiServiceError('timeout', `The AI provider did not answer within ${DEFAULT_TIMEOUT_MS / 1000}s`)),
    DEFAULT_TIMEOUT_MS,
  );
  const onCallerAbort = () => controller.abort(new AiServiceError('failed', 'Request was cancelled'));
  if (input.signal?.aborted) onCallerAbort();
  input.signal?.addEventListener('abort', onCallerAbort, { once: true });

  try {
    switch (aiStatus.answerProvider) {
      case 'fake':
        yield* streamFake(input, controller.signal);
        return;
      case 'anthropic':
        yield* streamAnthropic(input, controller.signal);
        return;
      case 'gemini':
        yield* streamGemini(input, controller.signal);
        return;
      default:
        throw new AiServiceError('failed', 'No LLM provider configured');
    }
  } catch (err) {
    if (err instanceof AiServiceError) throw err;
    if (controller.signal.aborted) throw abortError(controller.signal);
    throw new AiServiceError('failed', messageOf(err), err);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onCallerAbort);
  }
}
