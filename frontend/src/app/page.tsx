'use client';

import Link from 'next/link';
import { motion, useScroll, useSpring } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { LandingDetails } from '@/components/landing/LandingDetails';
import { LandingHero } from '@/components/landing/LandingHero';
import { useUser } from '@/lib/useUser';

export default function LandingPage() {
  const { user, loading } = useUser({ redirectToLogin: false });

  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 220,
    damping: 30,
    restDelta: 0.001,
  });

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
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
        <LandingHero signedIn={!!user} />
        <LandingDetails />
      </main>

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
