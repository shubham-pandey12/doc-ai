'use client';

import { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSearch,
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
}: MessageCardProps) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [showClosest, setShowClosest] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl border border-[var(--border-default)] bg-[var(--bg-subtle)] px-4 py-3 text-[15px] leading-relaxed text-[var(--text-primary)] sm:max-w-[78%]">
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        </div>
      </div>
    );
  }

  const validNumbers = new Set(message.sources.map((s) => s.n));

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

  // Insufficient evidence / refusal card — visually distinct so it NEVER looks like a verified answer
  if (message.notFound) {
    return (
      <div className="flex justify-start">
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

              {showClosest && (
                <ul className="mt-2.5 space-y-2">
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
                        <p className="mt-1 italic text-[var(--text-muted)]">Source deleted</p>
                      ) : (
                        <pre className="mt-1.5 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[var(--text-secondary)]">
                          {m.excerpt}
                        </pre>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Verified grounded answer card
  return (
    <div className="flex justify-start">
      <article className="w-full rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 shadow-2xs sm:p-6">
        <MarkdownAnswer
          content={message.content}
          validNumbers={validNumbers}
          activeCitation={isSelectedMessage ? activeCitation : null}
          onSelectCitation={(n) => onInspectCitation(message, n)}
        />

        {/* Answer Footer */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          {message.sources.length > 0 ? (
            <button
              type="button"
              onClick={() => onOpenSources(message)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)]"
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
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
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
      </article>
    </div>
  );
}
