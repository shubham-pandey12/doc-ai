'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { apiFetch } from '@/lib/api';
import type { User } from '@/lib/useUser';

interface AuthFormProps {
  mode: 'login' | 'signup';
}

interface DevCredentials {
  email: string;
  password: string;
}

const HIGHLIGHTS = [
  {
    icon: BookOpen,
    text: 'Inline source citations with exact passages, section paths, and page numbers',
  },
  {
    icon: Lock,
    text: 'Strict per-user isolation for uploaded PDFs, Markdown, and text files',
  },
  {
    icon: ShieldCheck,
    text: 'Honest refusals when your documents do not contain enough evidence',
  },
];

export function AuthForm({ mode }: AuthFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [devCredentials, setDevCredentials] = useState<DevCredentials | null>(null);
  const [devOpen, setDevOpen] = useState(true);

  const isSignup = mode === 'signup';

  useEffect(() => {
    if (isSignup) return;
    apiFetch<{ credentials: DevCredentials | null }>('/api/auth/dev-credentials')
      .then((data) => setDevCredentials(data.credentials))
      .catch(() => setDevCredentials(null));
  }, [isSignup]);

  const heading = isSignup ? 'Create your account' : 'Sign in to ViralLens Docs';
  const subtitle = isSignup
    ? 'Start uploading private documents and verifying AI answers.'
    : 'Enter your account credentials to open your workspace.';
  const submitLabel = isSignup ? 'Create account' : 'Sign in';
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
      // Back to the page the session expired on (same-site paths only), else the chat.
      const next = new URLSearchParams(window.location.search).get('next');
      // Path and simple query only: no "//", backslashes or encoded slashes (no open redirect).
      router.replace(next && /^\/(?!\/)[\w\-/]*(?:\?[\w\-=&]*)?$/.test(next) ? next : '/chat');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] lg:flex-row">
      {/* Left Brand Panel (Desktop) */}
      <aside className="relative hidden w-[44%] flex-col justify-between overflow-hidden border-r border-[var(--border-default)] bg-[var(--bg-sidebar)] p-10 xl:p-14 lg:flex">
        <div className="vl-dot-grid pointer-events-none absolute inset-0 opacity-50" aria-hidden="true" />
        <div className="vl-hero-wash pointer-events-none absolute inset-0" aria-hidden="true" />

        <div className="relative z-10">
          <BrandMark href="/" />
        </div>

        <div className="relative z-10 max-w-md">
          <motion.h2
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35 }}
            className="font-serif text-3xl font-medium leading-tight tracking-tight text-[var(--text-primary)] xl:text-4xl"
          >
            Answers you can verify, from documents only you can access.
          </motion.h2>

          <ul className="mt-8 space-y-4">
            {HIGHLIGHTS.map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.li
                  key={item.text}
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.28, delay: 0.1 + idx * 0.07 }}
                  className="flex items-start gap-3"
                >
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-border)]">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <span className="text-sm leading-relaxed text-[var(--text-secondary)]">
                    {item.text}
                  </span>
                </motion.li>
              );
            })}
          </ul>

          {/* Floating mini verified citation preview */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.32 }}
            className="mt-8 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 p-4 shadow-sm"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                <span className="rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px]">
                  [1]
                </span>
                company-policy.pdf
              </span>
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                Page 2
              </span>
            </div>
            <p className="mt-2 border-l-2 border-l-[var(--accent)] pl-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              &ldquo;Every factual claim is checked against your uploaded passages before an answer is shown.&rdquo;
            </p>
          </motion.div>
        </div>

        <p className="relative z-10 text-xs text-[var(--text-muted)]">
          Private document intelligence · Verifiable source citations
        </p>
      </aside>

      {/* Right Form Column */}
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-10 sm:px-8">
        <div className="mb-8 lg:hidden">
          <BrandMark href="/" />
        </div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: 'easeOut' }}
          className="w-full max-w-md"
        >
          <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 shadow-xs sm:p-8">
            <h1 className="font-serif text-2xl font-medium tracking-tight text-[var(--text-primary)]">
              {heading}
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{subtitle}</p>

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="email"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Email address
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@organization.com"
                  className="mt-1.5 block h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-border)]"
                />
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="block text-[13px] font-medium text-[var(--text-primary)]"
                >
                  Password
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={128}
                    autoComplete={isSignup ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={isSignup ? 'At least 8 characters' : 'Enter your password'}
                    className="block h-10 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pr-10 pl-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-border)]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute top-1/2 right-1.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {isSignup && (
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    Must be between 8 and 128 characters.
                  </p>
                )}
              </div>

              {error && (
                <p
                  role="alert"
                  className="rounded-lg border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-3.5 py-2.5 text-sm text-[var(--status-failed-text)]"
                >
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitting ? 'Please wait…' : submitLabel}
              </button>
            </form>

            <div className="mt-6 border-t border-[var(--border-subtle)] pt-5 text-center text-sm text-[var(--text-secondary)]">
              {isSignup ? (
                <>
                  Already have an account?{' '}
                  <Link
                    href="/login"
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Sign in
                  </Link>
                </>
              ) : (
                <>
                  Don&apos;t have an account?{' '}
                  <Link
                    href="/signup"
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Create one
                  </Link>
                </>
              )}
            </div>
          </div>

          {/* Development Login Helper (dev mode only) */}
          {devCredentials && (
            <div className="mt-4 rounded-xl border border-dashed border-[var(--status-processing-border)] bg-[var(--status-processing-bg)]/80 px-4 py-3 text-sm">
              <button
                type="button"
                onClick={() => setDevOpen((v) => !v)}
                aria-expanded={devOpen}
                className="flex w-full items-center justify-between text-left font-medium text-amber-950"
              >
                <span className="inline-flex items-center gap-2 text-[13px]">
                  <Terminal className="h-3.5 w-3.5 text-amber-700" />
                  Development login
                </span>
                {devOpen ? (
                  <ChevronUp className="h-4 w-4 text-amber-700" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-amber-700" />
                )}
              </button>

              <AnimatePresence initial={false}>
                {devOpen && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.18 }}
                    className="overflow-hidden"
                  >
                    <div className="mt-3 border-t border-amber-200/80 pt-3">
                      <dl className="grid grid-cols-1 gap-2 text-amber-950 sm:grid-cols-2">
                        <div>
                          <dt className="text-[11px] text-amber-800">Email</dt>
                          <dd className="truncate font-mono text-xs">{devCredentials.email}</dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-amber-800">Password</dt>
                          <dd className="font-mono text-xs">{devCredentials.password}</dd>
                        </div>
                      </dl>
                      <button
                        type="button"
                        onClick={() => {
                          setEmail(devCredentials.email);
                          setPassword(devCredentials.password);
                        }}
                        className="mt-3 h-8 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-50 active:scale-[0.98]"
                      >
                        Fill in credentials
                      </button>
                      <p className="mt-2 text-[11px] text-amber-800">
                        Shown only in local development.
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </motion.div>
      </main>
    </div>
  );
}
