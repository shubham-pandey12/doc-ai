'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';

export interface User {
  id: string;
  email: string;
}

interface UseUserOptions {
  redirectToLogin?: boolean;
  redirectIfAuthenticated?: string;
}

export function useUser(options: UseUserOptions = {}) {
  const { redirectToLogin = true, redirectIfAuthenticated } = options;
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setLoading(true);
    setError('');
    setAttempt((previous) => previous + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    apiFetch<{ user: User | null }>('/api/auth/me', { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setUser(data.user);
        setLoading(false);
        if (!data.user) {
          if (redirectToLogin) router.replace('/login');
          return;
        }
        if (redirectIfAuthenticated) {
          router.replace(redirectIfAuthenticated);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setUser(null);
        setLoading(false);
        if (err instanceof ApiError && err.status === 401) {
          if (redirectToLogin) router.replace('/login');
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not check your session.');
      });

    return () => controller.abort();
  }, [attempt, redirectToLogin, redirectIfAuthenticated, router]);

  return { user, loading, error, retry };
}
