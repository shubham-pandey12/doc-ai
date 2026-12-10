'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { User } from '@/lib/useUser';

interface AuthFormProps {
  mode: 'login' | 'signup';
}

interface DevCredentials {
  email: string;
  password: string;
}

export function AuthForm({ mode }: AuthFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [devCredentials, setDevCredentials] = useState<DevCredentials | null>(null);

  const isSignup = mode === 'signup';

  useEffect(() => {
    if (isSignup) return;
    apiFetch<{ credentials: DevCredentials | null }>('/api/auth/dev-credentials')
      .then((data) => setDevCredentials(data.credentials))
      .catch(() => setDevCredentials(null));
  }, [isSignup]);
  const title = isSignup ? 'Create an account' : 'Sign in';
  const submitLabel = isSignup ? 'Sign up' : 'Sign in';
  const endpoint = isSignup ? '/api/auth/signup' : '/api/auth/login';

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      await apiFetch<{ user: User }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      router.replace('/documents');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
          ViralLens Docs
        </h1>
        <p className="mt-1 text-sm text-neutral-500">{title}</p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-neutral-700">
              Email
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 block w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-neutral-700">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              minLength={8}
              maxLength={128}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              className="mt-1 block w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Please wait...' : submitLabel}
          </button>
        </form>

        <p className="mt-5 text-center text-sm text-neutral-600">
          {isSignup ? (
            <>
              Already have an account?{' '}
              <Link href="/login" className="font-medium text-neutral-900 underline">
                Sign in
              </Link>
            </>
          ) : (
            <>
              Don&apos;t have an account?{' '}
              <Link href="/signup" className="font-medium text-neutral-900 underline">
                Sign up
              </Link>
            </>
          )}
        </p>

        {devCredentials && (
          <div className="mt-5 rounded-lg border border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-sm">
            <p className="font-medium text-amber-900">Development login</p>
            <dl className="mt-2 space-y-1.5 text-amber-900">
              <div>
                <dt className="text-xs text-amber-700">Email</dt>
                <dd className="font-mono text-xs">{devCredentials.email}</dd>
              </div>
              <div>
                <dt className="text-xs text-amber-700">Password</dt>
                <dd className="font-mono text-xs">{devCredentials.password}</dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => {
                setEmail(devCredentials.email);
                setPassword(devCredentials.password);
              }}
              className="mt-3 w-full rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              Fill in
            </button>
            <p className="mt-2 text-xs text-amber-700">Shown only in development.</p>
          </div>
        )}
      </div>
    </main>
  );
}
