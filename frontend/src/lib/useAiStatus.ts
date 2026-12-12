'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api';

export interface AiStatus {
  embeddings: boolean;
  answers: boolean;
  missingKeys: string[];
}

export function useAiStatus(enabled: boolean): AiStatus | null {
  const [status, setStatus] = useState<AiStatus | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    apiFetch<{ ai: { embeddings: boolean; answers: boolean }; missingKeys: string[] }>('/api/health')
      .then((data) => {
        if (!cancelled) setStatus({ ...data.ai, missingKeys: data.missingKeys });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return status;
}
