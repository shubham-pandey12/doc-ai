import type { GeminiSettings, GeminiTestResult } from '@/lib/types';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  status: number;

  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** A session that expired mid-use: go to sign-in (auth endpoints report their own errors). */
function onUnauthorized(path: string, status: number): void {
  if (status !== 401 || path.startsWith('/api/auth/') || typeof window === 'undefined') return;
  if (!window.location.pathname.startsWith('/login')) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  const method = init?.method?.toUpperCase() ?? 'GET';
  const timeout = method === 'GET' || method === 'HEAD' ? AbortSignal.timeout(10_000) : undefined;
  const signal = timeout && init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout ?? init?.signal;
  const headers: HeadersInit = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...init?.headers,
  };

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      signal,
      credentials: 'include',
      headers,
    });
    if (res.ok) return await res.json() as T;
  } catch (err) {
    if (init?.signal?.aborted) throw err;
    if (timeout?.aborted) throw new ApiError('The server took too long to respond. Please try again.', 0);
    if (err instanceof SyntaxError) throw new ApiError('The server returned an invalid response. Please try again.', 0);
    throw new ApiError(
      'Unable to reach the server. Please check that the backend is running and try again.',
      0,
    );
  }

  let message = `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body?.error) message = body.error;
  } catch {
    // Keep the HTTP error if the response body is unreadable.
  }
  onUnauthorized(path, res.status);
  throw new ApiError(message, res.status);
}

/**
 * POSTs to a Server-Sent Events endpoint and resolves with the `final` event's payload.
 * Errors before the stream starts arrive as JSON with an HTTP status; errors after it starts
 * arrive as an `error` event. Both reject with ApiError. A stream that ends without `final`
 * (connection dropped) also rejects, so the caller never shows a half answer as complete.
 */
export async function apiStream<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
  /**
   * Progress while the answer is written: `status` (tool activity) and `delta` (answer text).
   * `followups` may arrive after `final`: the stream is read to its end in the background.
   */
  onEvent?: (event: 'status' | 'delta' | 'followups', data: Record<string, unknown>) => void,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError('Unable to reach the server. Please check that the backend is running and try again.', 0);
  }

  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const data = (await res.json()) as { error?: string; code?: string };
      if (data?.error) message = data.error;
      code = data?.code;
    } catch {
      // Not JSON
    }
    onUnauthorized(path, res.status);
    throw new ApiError(message, res.status, code);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let keepReading = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      // Events are separated by a blank line.
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event = 'message';
        const dataLines: string[] = [];
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) continue;
        if (event === 'status' || event === 'delta' || event === 'followups') {
          onEvent?.(event, JSON.parse(dataLines.join('\n')) as Record<string, unknown>);
          continue;
        }
        if (event !== 'final' && event !== 'error') continue;
        const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        if (event === 'final') {
          keepReading = true;
          void drain(reader, buffer, onEvent);
          return data as T;
        }
        throw new ApiError(
          typeof data.error === 'string' ? data.error : 'Something went wrong',
          typeof data.status === 'number' ? data.status : 500,
          typeof data.code === 'string' ? data.code : undefined,
        );
      }
    }
  } finally {
    if (!keepReading) reader.cancel().catch(() => {});
  }
  throw new ApiError('The connection was interrupted before the answer finished. Please try again.', 0);
}

/** Reads the events sent after `final` (follow-up suggestions) until the server closes the stream. */
async function drain(
  reader: ReadableStreamDefaultReader<string>,
  buffer: string,
  onEvent?: (event: 'status' | 'delta' | 'followups', data: Record<string, unknown>) => void,
): Promise<void> {
  try {
    while (true) {
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = /^event:\s*(.+)$/m.exec(raw)?.[1]?.trim();
        const data = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (event === 'followups' && data) onEvent?.('followups', JSON.parse(data) as Record<string, unknown>);
      }
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
    }
  } catch {
    // Suggestions are optional: a dropped connection only means none are shown.
  } finally {
    reader.cancel().catch(() => {});
  }
}

export function getGeminiSettings(signal?: AbortSignal): Promise<GeminiSettings> {
  return apiFetch<GeminiSettings>('/api/settings/gemini', { signal });
}

export function saveGeminiSettings(payload: { apiKey?: string; model?: string }): Promise<GeminiSettings> {
  return apiFetch<GeminiSettings>('/api/settings/gemini', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function testGeminiKey(apiKey?: string): Promise<GeminiTestResult> {
  return apiFetch<GeminiTestResult>('/api/settings/gemini/test', {
    method: 'POST',
    body: JSON.stringify(apiKey ? { apiKey } : {}),
  });
}

export function deleteGeminiKey(): Promise<GeminiSettings & { ok: boolean }> {
  return apiFetch<GeminiSettings & { ok: boolean }>('/api/settings/gemini', {
    method: 'DELETE',
  });
}
