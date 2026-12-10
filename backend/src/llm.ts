import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { aiStatus, config } from './config.js';

let anthropic: Anthropic | null = null;
let gemini: GoogleGenAI | null = null;

// Gemini 3.x models think before answering, and thinking tokens count toward maxOutputTokens.
const GEMINI_THINKING_HEADROOM = 2048;
const ATTEMPTS_PER_MODEL = 2;

export interface GenerateTextInput {
  system: string;
  prompt: string;
  maxTokens: number;
  /** Ask for a JSON response (Gemini enforces it; Claude is instructed by the prompt). */
  json?: boolean;
  /** Abort and throw after this many ms. */
  timeoutMs?: number;
}

function isTransient(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || (typeof status === 'number' && status >= 500);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function geminiModels(): string[] {
  const list = [config.GEMINI_CHAT_MODEL, ...config.GEMINI_FALLBACK_MODELS.split(',')]
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

async function generateWithGemini(
  { system, prompt, maxTokens, json }: GenerateTextInput,
  signal: AbortSignal,
): Promise<string> {
  gemini ??= new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  let lastError: unknown;

  for (const model of geminiModels()) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
      // A timed-out call stops here instead of retrying in the background and burning quota.
      if (signal.aborted) throw signal.reason;
      try {
        const response = await gemini.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction: system,
            maxOutputTokens: maxTokens + GEMINI_THINKING_HEADROOM,
            temperature: 0,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            ...(json ? { responseMimeType: 'application/json' } : {}),
            abortSignal: signal,
          },
        });
        const text = (response.text ?? '').trim();
        if (text) return text;
        // Empty output (e.g. budget spent on thinking) is a failure, never a silent "not found".
        lastError = new Error(
          `Gemini ${model} returned no text (finishReason=${response.candidates?.[0]?.finishReason ?? 'unknown'})`,
        );
        break;
      } catch (err) {
        lastError = err;
        if (signal.aborted || !isTransient(err)) throw signal.aborted ? signal.reason : err;
        console.warn(
          `[llm] ${model} attempt ${attempt} failed with ${(err as { status?: number }).status}; ` +
            (attempt < ATTEMPTS_PER_MODEL ? 'retrying' : 'trying next model'),
        );
        if (attempt < ATTEMPTS_PER_MODEL) await sleep(1000);
      }
    }
  }

  throw lastError ?? new Error('No Gemini model available');
}

/** Default ceiling for any LLM call, so a hung request can never block a request or a worker slot. */
const DEFAULT_TIMEOUT_MS = 60_000;

export async function generateText(input: GenerateTextInput): Promise<string> {
  const ms = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`LLM call timed out after ${ms}ms`)), ms);
  try {
    return await Promise.race([
      generateUnbounded(input, controller.signal),
      new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Parses the first JSON object in a model response (tolerates code fences or stray text). */
export function parseJsonObject<T>(text: string): T | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

async function generateUnbounded(input: GenerateTextInput, signal: AbortSignal): Promise<string> {
  if (aiStatus.answerProvider === 'anthropic') {
    anthropic ??= new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
    const message = await anthropic.messages.create(
      {
        model: config.ANTHROPIC_MODEL,
        max_tokens: input.maxTokens,
        system: input.system,
        messages: [{ role: 'user', content: input.prompt }],
      },
      { signal },
    );
    const block = message.content.find((b) => b.type === 'text');
    const text = block && block.type === 'text' ? block.text.trim() : '';
    // Same rule as Gemini: empty output is a service failure, never a silent "not found".
    if (!text) throw new Error(`Claude returned no text (stop_reason=${message.stop_reason})`);
    return text;
  }

  if (aiStatus.answerProvider === 'gemini') {
    return generateWithGemini(input, signal);
  }

  throw new Error('No LLM provider configured');
}
