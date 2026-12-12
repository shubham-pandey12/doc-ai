import crypto from 'node:crypto';
import { config, fakeAi } from './config.js';
import { db } from './db.js';
import { UserFacingError } from './ingest/extract.js';

/**
 * Per-user Gemini API key storage, AES-256-GCM encryption at rest, and key resolution.
 * Keys are never logged, never placed in URLs, never returned to the browser, and never
 * included in error messages.
 */

export const MISSING_GEMINI_KEY_MESSAGE = 'Add your Gemini key in Settings';

/** Models verified on the Gemini v1 API (v1beta-only aliases like *-latest return 404). */
const DEFAULT_AVAILABLE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
] as const;

export interface EncryptedKeyPayload {
  encryptedKey: string;
  iv: string;
  authTag: string;
}

export interface GeminiKeySettings {
  hasKey: boolean;
  keyLast4: string | null;
  model: string;
  availableModels: string[];
  serverKeyAvailable: boolean;
  source: 'user' | 'server' | 'none';
}

interface UserGeminiKeyRow {
  user_id: string;
  encrypted_key: string | null;
  iv: string | null;
  auth_tag: string | null;
  key_last4: string | null;
  model: string | null;
  created_at: number;
  updated_at: number;
}

function deriveAesKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

export function encryptApiKey(plaintext: string, secret = config.KEY_ENCRYPTION_SECRET): EncryptedKeyPayload {
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedKey: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptApiKey(payload: EncryptedKeyPayload, secret = config.KEY_ENCRYPTION_SECRET): string {
  const key = deriveAesKey(secret);
  const iv = Buffer.from(payload.iv, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');
  const ciphertext = Buffer.from(payload.encryptedKey, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function extractKeyLast4(apiKey: string): string {
  return apiKey.slice(-4);
}

export function maskApiKey(keyLast4: string | null): string {
  if (!keyLast4) return '';
  return `••••••••${keyLast4.slice(-4)}`;
}

/** Pure key resolution order: user key first, then server env key, otherwise a UserFacingError. */
export function resolveGeminiKeyFromSources(
  userKey: string | null | undefined,
  envKey: string | null | undefined,
): { apiKey: string; source: 'user' | 'server' } {
  const trimmedUser = userKey?.trim() ?? '';
  if (trimmedUser) return { apiKey: trimmedUser, source: 'user' };
  const trimmedEnv = envKey?.trim() ?? '';
  if (trimmedEnv) return { apiKey: trimmedEnv, source: 'server' };
  throw new UserFacingError(MISSING_GEMINI_KEY_MESSAGE);
}

export function availableGeminiModels(): string[] {
  const configured = [config.GEMINI_CHAT_MODEL, ...config.GEMINI_FALLBACK_MODELS.split(',')]
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set([...configured, ...DEFAULT_AVAILABLE_MODELS])];
}

function getRow(userId: string): UserGeminiKeyRow | undefined {
  return db
    .prepare(
      'SELECT user_id, encrypted_key, iv, auth_tag, key_last4, model, created_at, updated_at FROM user_gemini_keys WHERE user_id = ?',
    )
    .get(userId) as UserGeminiKeyRow | undefined;
}

export function getUserGeminiSettings(userId: string): GeminiKeySettings {
  const row = getRow(userId);
  const availableModels = availableGeminiModels();
  const hasKey = Boolean(row?.encrypted_key && row.iv && row.auth_tag);
  const serverKeyAvailable = Boolean(config.GEMINI_API_KEY.trim());
  const source: 'user' | 'server' | 'none' = hasKey ? 'user' : serverKeyAvailable ? 'server' : 'none';
  const model = row?.model && availableModels.includes(row.model) ? row.model : config.GEMINI_CHAT_MODEL;
  return {
    hasKey,
    keyLast4: hasKey ? (row?.key_last4 ?? null) : null,
    model,
    availableModels,
    serverKeyAvailable,
    source,
  };
}

/** Returns the decrypted key saved by this user, or null if none is stored. */
export function getUserSavedGeminiKey(userId: string): string | null {
  const row = getRow(userId);
  if (!row?.encrypted_key || !row.iv || !row.auth_tag) return null;
  try {
    return decryptApiKey({
      encryptedKey: row.encrypted_key,
      iv: row.iv,
      authTag: row.auth_tag,
    });
  } catch {
    throw new UserFacingError('Your saved Gemini key could not be read. Please save it again in Settings.');
  }
}

export function resolveUserGeminiKey(userId: string): { apiKey: string; source: 'user' | 'server' } {
  const userKey = getUserSavedGeminiKey(userId);
  return resolveGeminiKeyFromSources(userKey, config.GEMINI_API_KEY);
}

export function resolveUserGeminiModel(userId: string): string {
  const row = getRow(userId);
  const models = availableGeminiModels();
  return row?.model && models.includes(row.model) ? row.model : config.GEMINI_CHAT_MODEL;
}

export function userHasEmbeddingKey(userId: string): boolean {
  if (fakeAi) return true;
  if (config.GEMINI_API_KEY.trim()) return true;
  const row = getRow(userId);
  return Boolean(row?.encrypted_key && row.iv && row.auth_tag);
}

export function userHasAnswerKey(userId: string): boolean {
  if (fakeAi) return true;
  if (config.ANTHROPIC_API_KEY.trim()) return true;
  return userHasEmbeddingKey(userId);
}

export function saveUserGeminiSettings(
  userId: string,
  input: { apiKey?: string; model?: string },
): { settings: GeminiKeySettings; retriedDocuments: number } {
  const existing = getRow(userId);
  const now = Date.now();
  const encrypted = input.apiKey !== undefined ? encryptApiKey(input.apiKey) : null;
  const encryptedKey = encrypted ? encrypted.encryptedKey : (existing?.encrypted_key ?? null);
  const iv = encrypted ? encrypted.iv : (existing?.iv ?? null);
  const authTag = encrypted ? encrypted.authTag : (existing?.auth_tag ?? null);
  const keyLast4 = input.apiKey !== undefined ? extractKeyLast4(input.apiKey) : (existing?.key_last4 ?? null);
  const model = input.model !== undefined ? input.model : (existing?.model ?? null);

  db.prepare(
    `INSERT INTO user_gemini_keys (user_id, encrypted_key, iv, auth_tag, key_last4, model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       encrypted_key = excluded.encrypted_key,
       iv = excluded.iv,
       auth_tag = excluded.auth_tag,
       key_last4 = excluded.key_last4,
       model = excluded.model,
       updated_at = excluded.updated_at`,
  ).run(userId, encryptedKey, iv, authTag, keyLast4, model, existing?.created_at ?? now, now);

  let retriedDocuments = 0;
  if (input.apiKey !== undefined) {
    const res = db
      .prepare(
        `UPDATE documents
         SET status = 'queued', error = NULL, attempts = 0, next_attempt_at = 0, updated_at = ?
         WHERE user_id = ? AND status = 'failed' AND error LIKE ?`,
      )
      .run(now, userId, `${MISSING_GEMINI_KEY_MESSAGE}%`);
    retriedDocuments = Number(res.changes);
  }

  return { settings: getUserGeminiSettings(userId), retriedDocuments };
}

export function deleteUserGeminiKey(userId: string): GeminiKeySettings {
  db.prepare('DELETE FROM user_gemini_keys WHERE user_id = ?').run(userId);
  return getUserGeminiSettings(userId);
}

const TEST_TIMEOUT_MS = 15_000;

/**
 * Tests a Gemini API key with a minimal model-list call on the v1 endpoint.
 * Sends the key in the x-goog-api-key header (never in the URL) and returns plain-sentence messages.
 */
export async function testGeminiConnection(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  // GOOGLE_GEMINI_BASE_URL is read by the @google/genai SDK itself (not an app setting); honour it
  // so the test reaches the same host as real calls, including the stub server in the test suites.
  const baseUrl = (process.env.GOOGLE_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const url = `${baseUrl}/v1/models?pageSize=1`;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
    void res.body?.cancel();
    if (res.ok) {
      return { ok: true, message: 'Connected' };
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      return { ok: false, message: 'Invalid API key. Check that you copied the full key from Google AI Studio.' };
    }
    if (res.status === 429) {
      return { ok: false, message: 'Quota exceeded for this Gemini key. Check your usage limits or try again later.' };
    }
    return { ok: false, message: 'Google Gemini is temporarily unavailable. Please try again in a moment.' };
  } catch {
    return { ok: false, message: 'Network error while reaching Google Gemini. Check your connection and try again.' };
  }
}
