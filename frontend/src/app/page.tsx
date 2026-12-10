'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

interface HealthResponse {
  ok: boolean;
  db: boolean;
}

export default function HomePage() {
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');

  useEffect(() => {
    let cancelled = false;

    apiFetch<HealthResponse>('/api/health')
      .then((data) => {
        if (cancelled) return;
        if (data.ok && data.db) {
          setStatus('ok');
        } else {
          setStatus('error');
          setErrorMessage('Unexpected health response');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(err instanceof Error ? err.message : 'Failed to reach API');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          ViralLens Docs
        </h1>
        <p className="mt-1 text-sm text-neutral-500">
          System status
        </p>

        <div className="mt-4 rounded-lg border border-neutral-100 bg-neutral-50 px-4 py-3 text-sm font-medium">
          {status === 'loading' && (
            <span className="text-neutral-500">Checking API &amp; DB...</span>
          )}
          {status === 'ok' && (
            <span className="text-emerald-700">API: ok · DB: ok</span>
          )}
          {status === 'error' && (
            <span className="text-red-600">Error: {errorMessage}</span>
          )}
        </div>
      </div>
    </main>
  );
}
