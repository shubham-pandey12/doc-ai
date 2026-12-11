const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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
  const headers: HeadersInit = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...init?.headers,
  };

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch {
    throw new ApiError(
      'Unable to reach the server. Please check that the backend is running and try again.',
      0,
    );
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) {
        message = body.error;
      }
    } catch {
      // Ignore JSON parse errors on error responses
    }
    onUnauthorized(path, res.status);
    throw new ApiError(message, res.status);
  }

  return res.json() as Promise<T>;
}

export interface StreamHandlers {
  /** Draft text as the model writes it. The final message replaces it. */
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}

/**
 * POSTs to a Server-Sent Events endpoint and resolves with the `final` event's payload.
 * Errors before the stream starts arrive as JSON with an HTTP status; errors after it starts
 * arrive as an `error` event. Both reject with ApiError. A stream that ends without `final`
 * (connection dropped) also rejects, so the caller never shows a half answer as complete.
 */
export async function apiStream<T>(path: string, body: unknown, handlers: StreamHandlers = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: handlers.signal,
    });
  } catch (err) {
    if (handlers.signal?.aborted) throw err;
    throw new ApiError('Unable to reach the server. Please check that the backend is running and try again.', 0);
  }

  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // Not JSON
    }
    onUnauthorized(path, res.status);
    throw new ApiError(message, res.status);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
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
        if (dataLines.length === 0) continue; // heartbeat comment
        const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        if (event === 'delta' && typeof data.text === 'string') handlers.onDelta?.(data.text);
        else if (event === 'final') return data as T;
        else if (event === 'error') {
          throw new ApiError(
            typeof data.error === 'string' ? data.error : 'Something went wrong',
            typeof data.status === 'number' ? data.status : 500,
          );
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new ApiError('The connection was interrupted before the answer finished. Please try again.', 0);
}
