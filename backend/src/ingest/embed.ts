import OpenAI from 'openai';
import { config } from '../config.js';
import { UserFacingError } from './extract.js';

const EMBEDDING_MODEL = 'text-embedding-3-small';
const BATCH_SIZE = 100;
const MAX_RETRIES = 3;

let openaiClient: OpenAI | null = null;

function getClient(): OpenAI {
  if (!config.OPENAI_API_KEY) {
    throw new UserFacingError('Server is missing OPENAI_API_KEY');
  }
  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey: config.OPENAI_API_KEY });
  }
  return openaiClient;
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || (typeof status === 'number' && status >= 500 && status < 600);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedBatch(client: OpenAI, input: string[]): Promise<number[][]> {
  let attempt = 0;
  while (true) {
    try {
      const response = await client.embeddings.create({
        model: EMBEDDING_MODEL,
        input,
      });
      return response.data.map((item) => item.embedding);
    } catch (err) {
      attempt++;
      if (attempt > MAX_RETRIES || !isRetryableError(err)) {
        throw err;
      }
      const delayMs = 500 * Math.pow(2, attempt - 1);
      await sleep(delayMs);
    }
  }
}

export async function embedTexts(texts: string[]): Promise<Buffer[]> {
  const client = getClient();
  const buffers: Buffer[] = [];

  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const vectors = await embedBatch(client, batch);
    for (const vec of vectors) {
      buffers.push(Buffer.from(new Float32Array(vec).buffer));
    }
  }

  return buffers;
}

export async function embedQuery(text: string): Promise<Float32Array> {
  const client = getClient();
  const vectors = await embedBatch(client, [text]);
  const vec = vectors[0];
  if (!vec) {
    throw new Error('Empty embedding response');
  }
  return new Float32Array(vec);
}
