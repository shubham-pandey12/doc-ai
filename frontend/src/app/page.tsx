'use client';

import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { useUser } from '@/lib/useUser';

export default function LandingPage() {
  const { user, loading } = useUser({ redirectToLogin: false });

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Minimal Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <BrandMark href="/" />

          <nav aria-label="Primary" className="hidden items-center gap-7 text-sm text-[var(--text-secondary)] md:flex">
            <a href="#how-it-works" className="transition-colors hover:text-[var(--text-primary)]">
              How it works
            </a>
            <a href="#privacy" className="transition-colors hover:text-[var(--text-primary)]">
              Privacy &amp; Grounding
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            {!loading && user ? (
              <Link
                href="/chat"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                Open Workspace
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            ) : (
              <>
                <Link
                  href="/login"
                  className="inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="inline-flex h-9 items-center rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* Editorial Hero */}
        <section className="mx-auto max-w-6xl px-4 pt-14 pb-12 text-center sm:px-6 sm:pt-20 sm:pb-16">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-1 text-xs font-medium text-[var(--accent-text)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            Grounded Document Intelligence
          </div>

          <h1 className="mx-auto mt-6 max-w-3xl font-serif text-4xl font-medium leading-[1.1] tracking-tight text-[var(--text-primary)] sm:text-5xl lg:text-[54px]">
            Ask your private documents anything. Verify every sentence.
          </h1>

          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg">
            Upload PDF, TXT, and Markdown files into your isolated workspace. ViralLens Docs combines hybrid vector and keyword search with a server-side grounding guard so every claim links directly to its source passage.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              href={user ? '/chat' : '/signup'}
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-[var(--accent)] px-6 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              {user ? 'Open your workspace' : 'Start analyzing documents'}
              <ArrowRight className="h-4 w-4" />
            </Link>
            {!user && (
              <Link
                href="/login"
                className="inline-flex h-11 items-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                Sign in
              </Link>
            )}
          </div>

          {/* Product Interface Preview (Clean Illustrative Workspace Mockup) */}
          <div className="mx-auto mt-14 max-w-5xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-left shadow-md">
            {/* Browser chrome */}
            <div className="flex items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
              </div>
              <span className="rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                Workspace · Grounded Q&amp;A
              </span>
              <span className="w-10" aria-hidden="true" />
            </div>

            {/* 3-pane workspace preview */}
            <div className="grid grid-cols-1 divide-y divide-[var(--border-default)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Left pane */}
              <div className="bg-[var(--bg-sidebar)]/60 p-4 lg:col-span-3">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <span>Active Documents</span>
                  <span>3 Ready</span>
                </div>
                <ul className="mt-3 space-y-2 text-xs">
                  {['company-policy.pdf', 'q3-expenses-table.pdf', 'onboarding-notes.txt'].map(
                    (file) => (
                      <li
                        key={file}
                        className="flex items-center justify-between rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
                      >
                        <span className="flex min-w-0 items-center gap-2 truncate font-medium text-[var(--text-primary)]">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          <span className="truncate">{file}</span>
                        </span>
                        <span className="shrink-0 text-[10px] font-medium text-emerald-700">
                          Ready
                        </span>
                      </li>
                    ),
                  )}
                </ul>
                <div className="mt-4 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <Lock className="h-3 w-3 text-[var(--accent)]" />
                  <span>Partitioned per-user index</span>
                </div>
              </div>

              {/* Center pane */}
              <div className="p-5 lg:col-span-5">
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Question
                  </span>
                  <p className="mt-0.5 font-medium">
                    What is the annual home office stipend and how do employees submit expenses?
                  </p>
                </div>

                <div className="mt-4 space-y-2.5 text-[13px] leading-relaxed text-[var(--text-primary)]">
                  <p>
                    Full-time employees are eligible for an annual{' '}
                    <strong>$1,200 home office stipend</strong> for ergonomic furniture and
                    approved peripherals{' '}
                    <span className="rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      [1]
                    </span>
                    .
                  </p>
                  <p>
                    Itemized receipts must be submitted through the expense portal within{' '}
                    <strong>30 days of purchase</strong>{' '}
                    <span className="rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      [2]
                    </span>
                    .
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Grounded in 2 passages
                  </span>
                  <span>Click [1] or [2] to inspect</span>
                </div>
              </div>

              {/* Right pane */}
              <div className="bg-[var(--bg-canvas)]/60 p-4 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Source Verification
                  </span>
                  <span className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                    Citation [1]
                  </span>
                </div>

                <div className="mt-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    company-policy.pdf
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    Policy › 3. Home Office Stipend · Page 2
                  </p>
                  <div className="mt-2.5 rounded-r-md border-l-2 border-l-[var(--accent)] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    &ldquo;Full-time employees are eligible for an annual home office equipment
                    stipend of up to $1,200 per calendar year, covering ergonomic seating, desks,
                    and external monitors.&rdquo;
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <div className="max-w-xl">
            <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
              How it works
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
              Built for precision retrieval and transparent verification—never black-box summaries.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-8 md:grid-cols-3">
            <div>
              <span className="font-mono text-xs font-semibold text-[var(--accent)]">01</span>
              <h3 className="mt-2 text-base font-semibold text-[var(--text-primary)]">
                Upload Private Files
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                Upload PDF, TXT, and Markdown files up to 25 MB. Layout-aware extraction preserves
                headings, page ranges, and multi-row tables with repeated headers.
              </p>
            </div>
            <div>
              <span className="font-mono text-xs font-semibold text-[var(--accent)]">02</span>
              <h3 className="mt-2 text-base font-semibold text-[var(--text-primary)]">
                Hybrid Search &amp; Grounding
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                Combines vector similarity search and BM25 keyword retrieval with reciprocal-rank
                fusion, optional reranking, and a server-side grounding guard.
              </p>
            </div>
            <div>
              <span className="font-mono text-xs font-semibold text-[var(--accent)]">03</span>
              <h3 className="mt-2 text-base font-semibold text-[var(--text-primary)]">
                Verify Every Source
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                Click any inline citation to inspect the exact document, section heading path, page
                range, and verbatim excerpt side-by-side.
              </p>
            </div>
          </div>
        </section>

        {/* Privacy & Grounding Principles */}
        <section
          id="privacy"
          className="border-y border-[var(--border-default)] bg-[var(--bg-sidebar)]/70"
        >
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 py-16 sm:px-6 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
                Privacy &amp; Grounding Principles
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                Every design decision reflects how ViralLens Docs actually stores, indexes, and
                retrieves your data—no inflated claims.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:col-span-8">
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Per-user partitioned indexes
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Vector partitions, keyword queries, and uploaded files are scoped strictly to
                    your authenticated user ID.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Atomic version replacement
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Re-uploading a filename replaces the previous version in one transaction so
                    outdated passages are never retrieved.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Permanent deletion with citation scrubbing
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Deleting a document removes the file, chunks, and index entries, and scrubs its
                    excerpts from saved chat citations.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Explicit refusal when evidence is missing
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    If your documents don&apos;t support an answer, the app refuses rather than
                    guessing and highlights the distinction clearly.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 py-8 text-xs text-[var(--text-muted)] sm:flex-row sm:px-6">
        <BrandMark href="/" compact />
        <div className="flex items-center gap-6">
          <a href="#how-it-works" className="hover:text-[var(--text-primary)]">
            How it works
          </a>
          <a href="#privacy" className="hover:text-[var(--text-primary)]">
            Privacy
          </a>
          <Link href="/login" className="hover:text-[var(--text-primary)]">
            Sign in
          </Link>
          <Link href="/signup" className="hover:text-[var(--text-primary)]">
            Create account
          </Link>
        </div>
      </footer>
    </div>
  );
}
