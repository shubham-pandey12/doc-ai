'use client';

import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSearch,
  MessageCircleQuestion,
} from 'lucide-react';
import { MarkdownAnswer } from '@/components/chat/MarkdownAnswer';
import { useToast } from '@/components/ToastProvider';
import type { ChatMessage, CitationSource } from '@/lib/types';

interface MessageCardProps {
  message: ChatMessage;
  isSelectedMessage: boolean;
  activeCitation: number | null;
  onInspectCitation: (message: ChatMessage, citationNumber: number) => void;
  onOpenSources: (message: ChatMessage) => void;
  /** Asks a suggested follow-up; only given for the latest answer. */
  onAskFollowUp?: (question: string) => void;
  /** A question is being answered: suggestions cannot be asked yet. */
  busy?: boolean;
}

function formatPage(src: CitationSource): string {
  if (src.page == null) return '';
  if (src.pageEnd != null && src.pageEnd !== src.page) return ` · Pages ${src.page}–${src.pageEnd}`;
  return ` · Page ${src.page}`;
}

export function MessageCard({
  message,
  isSelectedMessage,
  activeCitation,
  onInspectCitation,
  onOpenSources,
  onAskFollowUp,
  busy = false,
}: MessageCardProps) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [showClosest, setShowClosest] = useState(false);

  const sourceMap = useMemo(() => {
    const m = new Map<number, CitationSource>();
    for (const s of message.sources) m.set(s.n, s);
    return m;
  }, [message.sources]);

  if (message.role === 'user') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        className="flex justify-end"
      >
        <div className="max-w-[85%] rounded-2xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-3 text-[15px] leading-relaxed text-[var(--text-primary)] sm:max-w-[78%]">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
      </motion.div>
    );
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      toast('Answer copied to clipboard', 'success');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast('Could not copy answer', 'error');
    }
  }

  // Insufficient evidence / refusal card
  if (message.notFound) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: 'easeOut' }}
        className="flex justify-start"
      >
        <div className="w-full rounded-2xl border border-[var(--status-processing-border)] bg-[var(--status-processing-bg)] p-5 text-amber-950 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-800">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>Insufficient Evidence</span>
          </div>

          <p className="mt-2.5 text-[15px] leading-relaxed text-amber-950">
            {message.content}
          </p>

          <p className="mt-2 text-xs text-amber-800/90">
            Try rephrasing your question, expanding your document scope, or uploading a document that covers this topic.
          </p>

          {message.closestMatches && message.closestMatches.length > 0 && (
            <div className="mt-4 border-t border-amber-200/80 pt-3">
              <button
                type="button"
                onClick={() => setShowClosest((v) => !v)}
                aria-expanded={showClosest}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-900 hover:underline"
              >
                {showClosest ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    Hide closest passages ({message.closestMatches.length})
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    Inspect closest passages found ({message.closestMatches.length})
                  </>
                )}
              </button>

              <AnimatePresence initial={false}>
                {showClosest && (
                  <motion.ul
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2 }}
                    className="mt-2.5 space-y-2 overflow-hidden"
                  >
                    {message.closestMatches.map((m, i) => (
                      <li
                        key={`${m.documentId}-${i}`}
                        className="rounded-xl border border-amber-200/80 bg-[var(--bg-surface)] p-3 text-xs text-[var(--text-primary)]"
                      >
                        <div className="font-medium text-[var(--text-primary)]">
                          {m.filename}
                          {m.section ? ` · ${m.section}` : ''}
                          {formatPage(m)}
                        </div>
                        {m.deleted || m.excerpt === null ? (
                          <p className="mt-1 italic text-[var(--text-muted)]">{m.outdated ? 'Replaced by a newer version' : 'Source deleted'}</p>
                        ) : (
                          <pre className="mt-1.5 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[var(--text-secondary)]">
                            {m.excerpt}
                          </pre>
                        )}
                      </li>
                    ))}
                  </motion.ul>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>
      </motion.div>
    );
  }

  // Verified grounded answer card
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: 'easeOut' }}
      className="flex justify-start"
    >
      <article className="w-full overflow-hidden rounded-2xl border border-[var(--border-default)] border-t-2 border-t-[var(--accent)]/80 bg-[var(--bg-surface)] p-5 shadow-xs transition-shadow hover:shadow-sm sm:p-6">
        {message.draft && (
          <p className="mb-2 text-xs font-medium text-[var(--text-muted)]" role="status">
            Draft — checking every sentence against your documents…
          </p>
        )}
        <MarkdownAnswer
          content={message.content}
          sourceMap={sourceMap}
          activeCitation={isSelectedMessage ? activeCitation : null}
          onSelectCitation={(n) => onInspectCitation(message, n)}
        />

        {!message.draft && onAskFollowUp && message.followUps && message.followUps.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-xs font-medium text-[var(--text-muted)]">You could also ask</p>
            <div className="flex flex-wrap gap-2">
              {message.followUps.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={busy}
                  onClick={() => onAskFollowUp(q)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] px-3 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <MessageCircleQuestion className="h-3.5 w-3.5 shrink-0" />
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Answer Footer (not for an unverified draft) */}
        {!message.draft && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          {message.sources.length > 0 ? (
            <button
              type="button"
              onClick={() => onOpenSources(message)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)] active:scale-[0.98]"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Grounded in {message.sources.length}{' '}
              {message.sources.length === 1 ? 'passage' : 'passages'}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <FileSearch className="h-3.5 w-3.5" />
              Response
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] active:scale-[0.97]"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy
              </>
            )}
          </button>
        </div>
        )}
      </article>
    </motion.div>
  );
}
