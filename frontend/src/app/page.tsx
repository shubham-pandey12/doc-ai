'use client';

import { useUser } from '@/lib/useUser';

export default function HomePage() {
  useUser({ redirectToLogin: true, redirectIfAuthenticated: '/documents' });

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <p className="text-sm text-neutral-500">Redirecting...</p>
    </main>
  );
}
