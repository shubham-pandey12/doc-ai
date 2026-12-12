import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, FileText, Lock } from 'lucide-react';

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

export function LandingDemo() {
  const [activeCitation, setActiveCitation] = useState<number>(1);
  const [userInteracted, setUserInteracted] = useState(false);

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
    <motion.div
      initial={{ opacity: 0, y: 26, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.55, delay: 0.24, ease: [0.16, 1, 0.3, 1] }}
      className="mx-auto mt-14 max-w-5xl overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-left shadow-[0_20px_50px_-15px_rgba(28,25,23,0.12)]"
    >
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

      <div className="grid grid-cols-1 divide-y divide-[var(--border-default)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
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
  );
}
