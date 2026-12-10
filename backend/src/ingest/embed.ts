import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import { UserFacingError } from './extract.js';

const BATCH_SIZE = 100;
const MAX_RETRIES = 3;

type TaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!config.GEMINI_API_KEY) {
    throw new UserFacingError('Server is missing GEMINI_API_KEY');
  }
  if (!client) {
    client = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  }
  return client;
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || (typeof status === 'number' && status >= 500 && status < 600);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedBatch(ai: GoogleGenAI, input: string[], taskType: TaskType): Promise<number[][]> {
  let attempt = 0;
  while (true) {
    try {
      const response = await ai.models.embedContent({
        model: config.GEMINI_EMBEDDING_MODEL,
        contents: input,
        config: { taskType, outputDimensionality: config.GEMINI_EMBEDDING_DIM },
      });
      const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
      if (vectors.length !== input.length || vectors.some((v) => v.length === 0)) {
        throw new Error(`Gemini returned ${vectors.length} embeddings for ${input.length} inputs`);
      }
      return vectors;
    } catch (err) {
      attempt++;
      if (attempt > MAX_RETRIES || !isRetryableError(err)) {
        throw err;
      }
      await sleep(500 * Math.pow(2, attempt - 1));
    }
  }
}

export async function embedTexts(texts: string[]): Promise<Buffer[]> {
  const ai = getClient();
  const buffers: Buffer[] = [];

  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const vectors = await embedBatch(ai, texts.slice(i, i + BATCH_SIZE), 'RETRIEVAL_DOCUMENT');
    for (const vec of vectors) {
      buffers.push(Buffer.from(new Float32Array(vec).buffer));
    }
  }

  return buffers;
}

export async function embedQuery(text: string): Promise<Float32Array> {
  const [vec] = await embedBatch(getClient(), [text], 'RETRIEVAL_QUERY');
  return new Float32Array(vec!);
}
