'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

export interface AiStatus {
  embeddings: boolean;
  answers: boolean;
  missingKeys: string[];
}

export function useAiStatus(): AiStatus | null {
  const [status, setStatus] = useState<AiStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ ai: { embeddings: boolean; answers: boolean }; missingKeys: string[] }>('/api/health')
      .then((data) => {
        if (!cancelled) setStatus({ ...data.ai, missingKeys: data.missingKeys });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return status;
}
