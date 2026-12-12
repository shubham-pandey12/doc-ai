import Link from 'next/link';
import { motion } from 'framer-motion';
import { ArrowUp, Calculator, FileText, ListTree, Loader2, Sparkles, Upload } from 'lucide-react';

const SUGGESTED_PROMPTS = [
  {
    icon: FileText,
    label: 'Summary',
    prompt: 'Summarize the key policies and guidelines in my documents.',
  },
  {
    icon: Calculator,
    label: 'Figures & Limits',
    prompt: 'What specific numbers, limits, or deadlines are mentioned?',
  },
  {
    icon: ListTree,
    label: 'Structure',
    prompt: 'List the main sections covered across my uploaded files.',
  },
];

// Friendly progress lines: they say the app is working without naming its internals.

export function ChatEmptyState({ processingCount }: { processingCount: number }) {
  return processingCount > 0 ? (
  <motion.div
    initial={{ opacity: 0, y: 10 }}
    animate={{ opacity: 1, y: 0 }}
    className="my-10 flex flex-col items-center rounded-2xl border border-[var(--status-processing-border)] bg-[var(--status-processing-bg)] p-8 text-center"
  >
    <Loader2 className="h-7 w-7 animate-spin text-amber-600" />
    <h2 className="mt-4 font-serif text-xl font-medium text-amber-950">
      Indexing your documents…
    </h2>
    <p className="mt-1.5 max-w-md text-sm text-amber-900/90">
      {processingCount}{' '}
      {processingCount === 1 ? 'document is' : 'documents are'} currently
      being extracted and indexed. Once they&apos;re ready, you can ask about their
      contents and continue with follow-up questions.
    </p>
  </motion.div>
  ) : (
  <motion.div
    initial={{ opacity: 0, y: 12 }}
    animate={{ opacity: 1, y: 0 }}
    className="my-10 flex flex-col items-center rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-10 text-center shadow-2xs"
  >
    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-border)]">
      <Upload className="h-5 w-5" />
    </span>
    <h2 className="mt-4 font-serif text-2xl font-medium text-[var(--text-primary)]">
      Upload your first document
    </h2>
    <p className="mt-2 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
      Add a PDF, TXT, or Markdown file. Ask about its contents and continue with
      follow-up questions in the same chat.
    </p>
    <Link
      href="/documents"
      className="mt-6 inline-flex h-10 items-center gap-2 rounded-lg bg-[var(--accent)] px-5 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
    >
      <Upload className="h-4 w-4" />
      Open Document Library
    </Link>
  </motion.div>
  );
}

interface SuggestedQuestionsProps {
  activeScopeCount: number;
  sending: boolean;
  submitQuestion: (question: string) => Promise<void>;
}

export function SuggestedQuestions({ activeScopeCount, sending, submitQuestion }: SuggestedQuestionsProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="relative my-6 flex flex-col items-center overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-6 py-10 text-center"
    >
      <div className="vl-dot-grid pointer-events-none absolute inset-0 opacity-45" aria-hidden="true" />
      <div className="vl-hero-wash pointer-events-none absolute inset-0" aria-hidden="true" />

      <span className="relative z-10 inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--bg-surface)] px-3.5 py-1 text-xs font-medium text-[var(--accent-text)] shadow-2xs">
        <Sparkles className="h-3.5 w-3.5" />
        {activeScopeCount} {activeScopeCount === 1 ? 'document' : 'documents'} ready for Q&amp;A
      </span>
      <h2 className="relative z-10 mt-4 font-serif text-2xl font-medium text-[var(--text-primary)] sm:text-3xl">
        What would you like to ask?
      </h2>
      <p className="relative z-10 mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
        Ask about your documents or follow up on an earlier answer. Hover or click inline citations to inspect exact
        passages side-by-side, or press{' '}
        <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
          Ctrl K
        </kbd>{' '}
        anytime to switch documents.
      </p>

      <div className="relative z-10 mt-7 grid w-full max-w-xl gap-2.5 text-left">
        {SUGGESTED_PROMPTS.map((item, idx) => {
          const Icon = item.icon;
          return (
            <motion.button
              key={item.prompt}
              type="button"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.08 + idx * 0.06 }}
              whileHover={{ y: -2, x: 2 }}
              whileTap={{ scale: 0.99 }}
              onClick={() => void submitQuestion(item.prompt)}
              disabled={sending}
              className="group flex items-center justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3 text-left shadow-2xs transition-all hover:border-[var(--accent-border)] hover:shadow-sm disabled:opacity-50"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--accent)] transition-colors group-hover:bg-[var(--accent-soft)]">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {item.label}
                  </span>
                  <span className="text-[13.5px] text-[var(--text-primary)]">
                    {item.prompt}
                  </span>
                </div>
              </div>
              <ArrowUp className="h-4 w-4 shrink-0 rotate-45 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--accent)]" />
            </motion.button>
          );
        })}
      </div>
    </motion.div>
  );
}
