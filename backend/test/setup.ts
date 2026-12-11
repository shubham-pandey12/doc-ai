/**
 * Loaded before every test file (node --import). Tests never touch the real data/ folder:
 * each run gets a throwaway database and upload directory, and the fake AI providers.
 * The reranker model cache is shared with the app so it isn't downloaded again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-test-'));

process.env.NODE_ENV = 'test';
process.env.AI_FAKE = '1';
process.env.DATA_DIR = dataDir;
process.env.MODELS_DIR ??= path.join(root, 'data', 'models');
process.env.JWT_SECRET ??= 'test-only-secret-that-is-at-least-32-characters';
process.env.DEV_ADMIN_EMAIL = '';
process.env.DEV_ADMIN_PASSWORD = '';
process.env.SUMMARIES = 'off';
// The API tests exercise search; small samples would otherwise be read whole (unit-tested separately).
process.env.WHOLE_CONTEXT_MAX_CHARS ??= '0';

process.on('exit', () => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows may still hold the SQLite file briefly; the OS temp cleaner will remove it.
  }
});
