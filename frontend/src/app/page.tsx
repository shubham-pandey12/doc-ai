'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useScroll, useSpring } from 'framer-motion';
import {
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  FileText,
  Lock,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { useUser } from '@/lib/useUser';

interface DemoCitation {
  n: number;
  filename: string;
  section: string;
  page: string;
  excerpt: string;
}

const DEMO_CITATIONS: Record<number, DemoCitation> = {
  1: {
    n: 1,
    filename: 'company-policy.pdf',
    section: 'Policy › 3. Home Office Stipend',
    page: 'Page 2',
    excerpt:
      'Full-time employees are eligible for an annual home office equipment stipend of up to $1,200 per calendar year, covering ergonomic seating, desks, and external monitors.',
  },
  2: {
    n: 2,
    filename: 'q3-expenses-table.pdf',
    section: 'Expense Guidelines › Reimbursement Schedule',
    page: 'Page 4',
    excerpt:
      'Itemized receipts must be submitted via the expense portal within 30 days of purchase. Approved claims are reimbursed in the next bi-weekly payroll cycle.',
  },
};

const DEMO_DOCS = [
  { filename: 'company-policy.pdf', meta: 'PDF · 6p', citationNum: 1 },
  { filename: 'q3-expenses-table.pdf', meta: 'PDF · 12p', citationNum: 2 },
  { filename: 'onboarding-notes.txt', meta: 'TXT · 1p', citationNum: 1 },
];

export default function LandingPage() {
  const { user, loading } = useUser({ redirectToLogin: false });
  const [activeCitation, setActiveCitation] = useState<number>(1);
  const [userInteracted, setUserInteracted] = useState(false);

  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 220,
    damping: 30,
    restDelta: 0.001,
  });

  // Gentle auto-cycle between [1] and [2] until the visitor clicks one
  useEffect(() => {
    if (userInteracted) return;
    const timer = setInterval(() => {
      setActiveCitation((prev) => (prev === 1 ? 2 : 1));
    }, 4500);
    return () => clearInterval(timer);
  }, [userInteracted]);

  function selectCitation(n: number) {
    setUserInteracted(true);
    setActiveCitation(n);
  }

  const currentSource = DEMO_CITATIONS[activeCitation] ?? DEMO_CITATIONS[1];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Sticky Navigation + Hairline Scroll Progress */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <BrandMark href="/" />

          <nav
            aria-label="Primary"
            className="hidden items-center gap-7 text-sm text-[var(--text-secondary)] md:flex"
          >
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
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white shadow-xs transition-all hover:bg-[var(--accent-hover)] active:scale-[0.98]"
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
                  className="inline-flex h-9 items-center rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white shadow-xs transition-all hover:bg-[var(--accent-hover)] active:scale-[0.98]"
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
        <motion.div
          style={{ scaleX }}
          className="h-[2px] origin-left bg-[var(--accent)]"
        />
      </header>

      <main>
        {/* Editorial Hero with Architectural Texture & Ambient Depth */}
        <section className="relative overflow-hidden border-b border-[var(--border-subtle)]">
          <div className="vl-dot-grid pointer-events-none absolute inset-0 opacity-60" aria-hidden="true" />
          <div className="vl-hero-wash pointer-events-none absolute inset-0" aria-hidden="true" />

          <div className="relative mx-auto max-w-6xl px-4 pt-14 pb-16 text-center sm:px-6 sm:pt-20 sm:pb-24">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35 }}
              className="inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--bg-surface)] px-3.5 py-1 text-xs font-medium text-[var(--accent-text)] shadow-2xs"
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--accent)]" />
              </span>
              Grounded Document Intelligence
            </motion.div>

            <motion.h1
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: 0.06 }}
              className="mx-auto mt-6 max-w-3xl font-serif text-4xl font-medium leading-[1.08] tracking-tight text-[var(--text-primary)] sm:text-5xl lg:text-[58px]"
            >
              Ask your private documents anything. Verify every sentence.
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: 0.12 }}
              className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg"
            >
              Upload PDF, TXT, and Markdown files into your isolated workspace. ViralLens Docs combines hybrid vector and keyword search with a server-side grounding guard so every claim links directly to its source passage.
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: 0.18 }}
              className="mt-8 flex flex-wrap items-center justify-center gap-3"
            >
              <Link
                href={user ? '/chat' : '/signup'}
                className="group inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-6 text-sm font-medium text-white shadow-sm transition-all hover:-translate-y-0.5 hover:bg-[var(--accent-hover)] hover:shadow-md active:translate-y-0"
              >
                {user ? 'Open your workspace' : 'Start analyzing documents'}
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </Link>
              {!user && (
                <Link
                  href="/login"
                  className="inline-flex h-11 items-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 text-sm font-medium text-[var(--text-primary)] shadow-2xs transition-all hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:bg-[#fcfbfa] active:translate-y-0"
                >
                  Sign in
                </Link>
              )}
            </motion.div>

            {/* Interactive 3-Pane Workspace Preview */}
            <motion.div
              initial={{ opacity: 0, y: 26, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.55, delay: 0.24, ease: [0.16, 1, 0.3, 1] }}
              className="mx-auto mt-14 max-w-5xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-left shadow-[0_20px_50px_-15px_rgba(28,25,23,0.12)]"
            >
              {/* Browser chrome */}
              <div className="flex items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
                  <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
                  <span className="h-2.5 w-2.5 rounded-full bg-[#d6d2c9]" />
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                  Live Interactive Preview · Click [1] or [2]
                </span>
                <span className="w-10" aria-hidden="true" />
              </div>

              {/* 3-pane workspace preview */}
              <div className="grid grid-cols-1 divide-y divide-[var(--border-default)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Left pane */}
                <div className="bg-[var(--bg-sidebar)]/65 p-4 lg:col-span-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    <span>Active Documents</span>
                    <span className="text-emerald-700">3 Ready</span>
                  </div>
                  <ul className="mt-3 space-y-2 text-xs">
                    {DEMO_DOCS.map((doc) => {
                      const isFocused = currentSource.filename === doc.filename;
                      return (
                        <li key={doc.filename}>
                          <motion.button
                            type="button"
                            whileHover={{ x: 2 }}
                            whileTap={{ scale: 0.98 }}
                            onClick={() => selectCitation(doc.citationNum)}
                            className={`flex w-full items-center justify-between rounded-xl border px-2.5 py-2 text-left transition-all ${
                              isFocused
                                ? 'border-[var(--accent)] bg-[var(--bg-surface)] shadow-2xs ring-1 ring-[var(--accent-border)]'
                                : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="flex items-center gap-1.5 truncate font-medium text-[var(--text-primary)]">
                                <FileText
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    isFocused ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                                  }`}
                                />
                                <span className="truncate">{doc.filename}</span>
                              </span>
                              <span className="mt-0.5 block pl-5 text-[10px] text-[var(--text-muted)]">
                                {doc.meta}
                              </span>
                            </div>
                            <span className="shrink-0 text-[10px] font-medium text-emerald-700">
                              Ready
                            </span>
                          </motion.button>
                        </li>
                      );
                    })}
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
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.9 }}
                        onClick={() => selectCitation(1)}
                        className={`mx-0.5 inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition-all ${
                          activeCitation === 1
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-xs'
                            : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white'
                        }`}
                      >
                        [1]
                      </motion.button>
                      .
                    </p>
                    <p>
                      Itemized receipts must be submitted through the expense portal within{' '}
                      <strong>30 days of purchase</strong>{' '}
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.9 }}
                        onClick={() => selectCitation(2)}
                        className={`mx-0.5 inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition-all ${
                          activeCitation === 2
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-xs'
                            : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white'
                        }`}
                      >
                        [2]
                      </motion.button>
                      .
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1 font-medium text-[var(--accent)]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Grounded in 2 passages
                    </span>
                    <span>Click [1] or [2] to verify</span>
                  </div>
                </div>

                {/* Right pane — Animated Source Verification */}
                <div className="bg-[var(--bg-canvas)]/70 p-4 lg:col-span-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Source Verification
                    </span>
                    <span className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                      Citation [{currentSource.n}]
                    </span>
                  </div>

                  <AnimatePresence mode="wait">
                    <motion.div
                      key={currentSource.n}
                      initial={{ opacity: 0, y: 8, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -8, scale: 0.98 }}
                      transition={{ duration: 0.22, ease: 'easeOut' }}
                      className="mt-3 overflow-hidden rounded-xl border border-[var(--accent)]/60 bg-[var(--bg-surface)] shadow-xs ring-1 ring-[var(--accent-border)]"
                    >
                      <div className="p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            {currentSource.filename}
                          </p>
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            {currentSource.page}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {currentSource.section}
                        </p>
                        <div className="mt-2.5 rounded-r-md border-l-2 border-l-[var(--accent)] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                          &ldquo;{currentSource.excerpt}&rdquo;
                        </div>
                      </div>
                      {/* Subtle auto-cycle progress hairline */}
                      {!userInteracted && (
                        <motion.div
                          key={`bar-${currentSource.n}`}
                          initial={{ scaleX: 0 }}
                          animate={{ scaleX: 1 }}
                          transition={{ duration: 4.5, ease: 'linear' }}
                          className="h-[2px] origin-left bg-[var(--accent)]/60"
                        />
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
          </div>
        </section>

        {/* How It Works — Tactile Interactive Cards */}
        <section id="how-it-works" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.3 }}
            transition={{ duration: 0.35 }}
            className="max-w-xl"
          >
            <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
              How it works
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
              Built for precision retrieval and transparent verification—never black-box summaries.
            </p>
          </motion.div>

          <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-3">
            {[
              {
                step: '01',
                icon: UploadCloud,
                title: 'Upload Private Files',
                body: 'Upload PDF, TXT, and Markdown files up to 25 MB. Layout-aware extraction preserves headings, page ranges, and multi-row tables with repeated headers.',
              },
              {
                step: '02',
                icon: SearchCheck,
                title: 'Hybrid Search & Grounding',
                body: 'Combines vector similarity search and BM25 keyword retrieval with reciprocal-rank fusion, optional reranking, and a server-side grounding guard.',
              },
              {
                step: '03',
                icon: BookOpenCheck,
                title: 'Verify Every Source',
                body: 'Hover or click any inline citation to inspect the exact document, section heading path, page range, and verbatim excerpt side-by-side.',
              },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.step}
                  initial={{ opacity: 0, y: 16 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.25 }}
                  transition={{ duration: 0.34, delay: idx * 0.08 }}
                  whileHover={{ y: -4 }}
                  className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 shadow-2xs transition-colors hover:border-[var(--accent-border)] hover:shadow-md"
                >
                  <div className="flex items-center justify-between">
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-border)]">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="font-mono text-xs font-semibold text-[var(--text-muted)]">
                      {item.step}
                    </span>
                  </div>
                  <h3 className="mt-5 text-base font-semibold text-[var(--text-primary)]">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {item.body}
                  </p>
                </motion.div>
              );
            })}
          </div>
        </section>

        {/* Privacy & Grounding Principles */}
        <section
          id="privacy"
          className="border-y border-[var(--border-default)] bg-[var(--bg-sidebar)]/70"
        >
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-10 px-4 py-16 sm:px-6 sm:py-20 lg:grid-cols-12">
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.3 }}
              transition={{ duration: 0.35 }}
              className="lg:col-span-4"
            >
              <h2 className="font-serif text-3xl font-medium tracking-tight text-[var(--text-primary)]">
                Privacy &amp; Grounding Principles
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
                Every design decision reflects how ViralLens Docs actually stores, indexes, and
                retrieves your data—no inflated claims.
              </p>
            </motion.div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-8">
              {[
                {
                  icon: Lock,
                  title: 'Per-user partitioned indexes',
                  body: 'Vector partitions, keyword queries, and uploaded files are scoped strictly to your authenticated user ID.',
                },
                {
                  icon: RefreshCw,
                  title: 'Atomic version replacement',
                  body: 'Re-uploading a filename replaces the previous version in one transaction so outdated passages are never retrieved.',
                },
                {
                  icon: Trash2,
                  title: 'Permanent deletion with citation scrubbing',
                  body: 'Deleting a document removes the file, chunks, and index entries, and scrubs its excerpts from saved chat citations.',
                },
                {
                  icon: ShieldAlert,
                  title: 'Explicit refusal when evidence is missing',
                  body: "If your documents don't support an answer, the app refuses rather than guessing and highlights the distinction clearly.",
                },
              ].map((item, idx) => {
                const Icon = item.icon;
                return (
                  <motion.div
                    key={item.title}
                    initial={{ opacity: 0, y: 12 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.25 }}
                    transition={{ duration: 0.3, delay: idx * 0.06 }}
                    whileHover={{ y: -2 }}
                    className="flex items-start gap-3.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-2xs transition-colors hover:border-[var(--border-strong)]"
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        {item.title}
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {item.body}
                      </p>
                    </div>
                  </motion.div>
                );
              })}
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
