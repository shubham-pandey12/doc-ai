import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

export const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const samplesDir = path.resolve(backendDir, '../samples');
const firstPort = 4400 + Math.floor(Math.random() * 400);
export const providerPort = firstPort + 400;
let nextPort = firstPort;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Client {
  cookie = '';

  constructor(private readonly baseUrl: string) {}

  async req(method: string, url: string, body?: unknown, signal?: AbortSignal) {
    const isForm = body instanceof FormData;
    const res = await fetch(this.baseUrl + url, {
      method,
      signal,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return res;
  }

  async json(method: string, url: string, body?: unknown) {
    const res = await this.req(method, url, body);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  }

  async signup(name: string) {
    const r = await this.json('POST', '/api/auth/signup', { email: `${name}-${Date.now()}@example.test`, password: 'test-password-1' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }

  async upload(filename: string, content: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(content)]), filename);
    return this.json('POST', '/api/documents', form);
  }

  async waitReady() {
    for (let i = 0; i < 200; i++) {
      const { body } = await this.json('GET', '/api/documents');
      const docs = body.documents as { id: string; status: string; filename: string; error: string | null; pages: number | null }[];
      const failed = docs.find((d) => d.status === 'failed');
      if (failed) throw new Error(`${failed.filename} failed: ${failed.error}`);
      if (docs.every((d) => d.status === 'ready')) return docs;
      await sleep(150);
    }
    throw new Error('documents never became ready');
  }

  ask(question: string, documentIds?: string[]) {
    return this.json('POST', '/api/chat', { question, ...(documentIds ? { documentIds } : {}) });
  }

  /** Reads an SSE response into its events. */
  async askStream(question: string, signal?: AbortSignal, onEvent?: (e: string) => void, documentIds?: string[]) {
    const res = await this.req('POST', '/api/chat/stream', { question, documentIds }, signal);
    if (!res.headers.get('content-type')?.includes('text/event-stream')) {
      return { status: res.status, events: [] as { event: string; data: any }[], body: await res.json() };
    }
    const events: { event: string; data: any }[] = [];
    const text = res.body!.pipeThrough(new TextDecoderStream());
    let buffer = '';
    for await (const part of text) {
      buffer += part;
      let i: number;
      while ((i = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1];
        const data = /^data: (.*)$/m.exec(raw)?.[1];
        if (event && data) {
          events.push({ event, data: JSON.parse(data) });
          onEvent?.(event);
        }
      }
    }
    return { status: res.status, events, body: null };
  }
}

export function createApiSuite() {
  const port = nextPort++;
  const baseUrl = `http://127.0.0.1:${port}`;
  const createClient = () => new Client(baseUrl);
  let server: ChildProcess;
  let exited: Promise<unknown> | undefined;
  let dir: string;
  let serverLog = '';

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-api-'));
    server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: backendDir,
      env: { ...process.env, DATA_DIR: dir, PORT: String(port), LOG_LEVEL: 'info', FRONTEND_ORIGIN: 'http://localhost:3000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    exited = once(server, 'exit');
    server.stdout!.on('data', (chunk) => { serverLog += chunk; });
    server.stderr!.on('data', (chunk) => { serverLog += chunk; });
    for (let i = 0; i < 150; i++) {
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        if (response.ok && (await response.json()).reranker.ready) return;
      } catch {
        // The server is still starting.
      }
      await sleep(200);
    }
    throw new Error(`server did not start:\n${serverLog}`);
  });

  after(async () => {
    server?.kill();
    await exited;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    if (process.env.TEST_VERBOSE === '1') console.log(serverLog);
  });

  return { baseUrl, createClient, dataDir: () => dir, getLog: () => serverLog };
}

export async function uploadSampleDocuments(client: Client) {
  const docIds: Record<string, string> = {};
  for (const filename of ['sample-policy.pdf', 'sample-table.pdf', 'sample-notes.txt']) {
    const result = await client.upload(filename, fs.readFileSync(path.join(samplesDir, filename)));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    docIds[filename] = result.body.document.id;
  }
  await client.waitReady();
  return docIds;
}
