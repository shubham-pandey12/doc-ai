'use client';

import { useEffect, useState } from 'react';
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

  useEffect(() => {
    let cancelled = false;

    apiFetch<{ user: User | null }>('/api/auth/me')
      .then((data) => {
        if (cancelled) return;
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
        if (cancelled) return;
        setUser(null);
        setLoading(false);
        if (redirectToLogin && (!(err instanceof ApiError) || err.status === 401)) {
          router.replace('/login');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [redirectToLogin, redirectIfAuthenticated, router]);

  return { user, loading };
}
