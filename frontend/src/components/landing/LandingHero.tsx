import Link from 'next/link';
import { motion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { LandingDemo } from '@/components/landing/LandingDemo';

export function LandingHero({ signedIn }: { signedIn: boolean }) {
  return (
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
          Upload PDF, TXT, and Markdown files into your isolated workspace. The assistant searches your documents and links cited passages so you can check the answer.
        </motion.p>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, delay: 0.18 }}
          className="mt-8 flex flex-wrap items-center justify-center gap-3"
        >
          <Link
            href={signedIn ? '/chat' : '/signup'}
            className="group inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-6 text-sm font-medium text-white shadow-sm transition-all hover:-translate-y-0.5 hover:bg-[var(--accent-hover)] hover:shadow-md active:translate-y-0"
          >
            {signedIn ? 'Open your workspace' : 'Start analyzing documents'}
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </Link>
          {!signedIn && (
            <Link
              href="/login"
              className="inline-flex h-11 items-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-6 text-sm font-medium text-[var(--text-primary)] shadow-2xs transition-all hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:bg-[#fcfbfa] active:translate-y-0"
            >
              Sign in
            </Link>
          )}
        </motion.div>

        <LandingDemo />
      </div>
    </section>
  );
}
