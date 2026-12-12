import { useMemo, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { FileText, Loader2, MessageSquareText, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react';
import { FileTypeBadge, StatusBadge, formatDocDate, type DocumentStatus } from '@/components/DocumentBadges';
import type { DocumentItem } from '@/lib/types';

type StatusFilter = 'all' | DocumentStatus;

interface DocumentTableProps {
  documents: DocumentItem[];
  counts: Record<StatusFilter, number>;
  docsLoading: boolean;
  uploading: boolean;
  uploadsDisabled: boolean;
  retryingId: string | null;
  deletingId: string | null;
  openFilePicker: () => void;
  handleRetry: (doc: DocumentItem) => Promise<void>;
  setPendingDelete: (doc: DocumentItem) => void;
}

export function DocumentTable({
  documents, counts, docsLoading, uploading, uploadsDisabled, retryingId, deletingId,
  openFilePicker, handleRetry, setPendingDelete,
}: DocumentTableProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const filteredDocuments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (statusFilter !== 'all' && doc.status !== statusFilter) return false;
      return doc.filename.toLowerCase().includes(q);
    });
  }, [documents, searchQuery, statusFilter]);

  const filterTabs: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'ready', label: 'Ready', count: counts.ready },
    { id: 'processing', label: 'Processing', count: counts.processing },
    { id: 'failed', label: 'Failed', count: counts.failed },
  ];

  return (
    <>
    {documents.length > 0 && (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search documents…"
            aria-label="Search documents"
            className="h-9 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pr-3 pl-9 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-border)]"
          />
        </div>

        <div
          role="tablist"
          aria-label="Filter documents by status"
          className="flex items-center gap-1 overflow-x-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-1"
        >
          {filterTabs.map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.id)}
                className={`relative shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="doc-filter-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 rounded-md bg-[var(--bg-subtle)] shadow-2xs ring-1 ring-[var(--border-default)]"
                  />
                )}
                <span className="relative z-10">
                  {tab.label} ({tab.count})
                </span>
              </button>
            );
          })}
        </div>
      </div>
    )}

    <section className="overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xs">
      {docsLoading ? (
        <div className="divide-y divide-[var(--border-subtle)]">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2.5 p-5">
              <div className="h-4 w-48 animate-pulse rounded bg-[var(--bg-hover)]" />
              <div className="h-3 w-72 animate-pulse rounded bg-[var(--bg-subtle)]" />
            </div>
          ))}
        </div>
      ) : documents.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-12 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]">
            <FileText className="h-5 w-5" />
          </span>
          <p className="mt-3 text-sm font-medium text-[var(--text-primary)]">
            Your document library is empty
          </p>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
            Upload a PDF, TXT, or Markdown document above to extract its text and start asking grounded questions.
          </p>
        </div>
      ) : filteredDocuments.length === 0 ? (
        <div className="px-6 py-10 text-center">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            No documents match your filter
          </p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
            className="mt-2 text-xs font-medium text-[var(--accent)] hover:underline"
          >
            Clear search and filters
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          <AnimatePresence initial={false}>
            {filteredDocuments.map((doc) => (
              <motion.li
                key={doc.id}
                layout
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18 }}
                className="p-4 transition-colors hover:bg-[#fcfbfa] sm:p-5"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="max-w-full truncate text-[14.5px] font-semibold text-[var(--text-primary)]"
                        title={doc.filename}
                      >
                        {doc.filename}
                      </span>
                      <FileTypeBadge filename={doc.filename} />
                      {doc.replacesId && (
                        <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          New version
                        </span>
                      )}
                      <StatusBadge status={doc.status} />
                      <span className="text-xs text-[var(--text-muted)]">
                        {doc.pages !== null
                          ? `${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'} · `
                          : ''}
                        Uploaded {formatDocDate(doc.createdAt)}
                      </span>
                    </div>

                    {doc.status === 'processing' && (
                      <div className="mt-2.5 space-y-1.5">
                        <p className="text-[13px] text-[var(--text-muted)]">
                          Extracting layout, chunking sections, and generating embeddings…
                        </p>
                        <div className="vl-shimmer-bar h-1.5 w-full max-w-xs rounded-full bg-[var(--status-processing-bg)]" />
                      </div>
                    )}

                    {doc.status === 'failed' && doc.error && (
                      <p className="mt-2 text-[13px] text-[var(--status-failed-text)]">
                        {doc.error}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {doc.status === 'ready' && (
                      <>
                        <Link
                          href={`/chat?doc=${encodeURIComponent(doc.id)}`}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 text-xs font-medium text-[var(--accent-text)] transition-all hover:bg-[var(--accent)] hover:text-white active:scale-[0.97]"
                        >
                          <MessageSquareText className="h-3.5 w-3.5" />
                          Ask in Chat
                        </Link>
                        <button
                          type="button"
                          disabled={uploading || uploadsDisabled}
                          onClick={openFilePicker}
                          title="Upload a newer version with the same filename to replace"
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Replace
                        </button>
                      </>
                    )}

                    {doc.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => void handleRetry(doc)}
                        disabled={retryingId === doc.id || uploadsDisabled}
                        title={
                          uploadsDisabled
                            ? 'Configure AI keys first'
                            : 'Retry processing this document'
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {retryingId === doc.id ? 'Retrying…' : 'Retry'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setPendingDelete(doc)}
                      disabled={deletingId === doc.id}
                      aria-label={doc.replacesId ? `Discard replacement for ${doc.filename}` : `Delete ${doc.filename}`}
                      title={doc.replacesId ? `Discard replacement for ${doc.filename}` : `Delete ${doc.filename}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[var(--text-muted)] transition-colors hover:border-[var(--status-failed-border)] hover:bg-[var(--status-failed-bg)] hover:text-[var(--status-failed-text)] disabled:opacity-50"
                    >
                      {deletingId === doc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </section>
    </>
  );
}
