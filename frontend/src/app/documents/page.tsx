'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  CloudUpload,
  FileText,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { ConfirmModal } from '@/components/ConfirmModal';
import {
  FileTypeBadge,
  StatusBadge,
  formatDocDate,
  type DocumentStatus,
} from '@/components/DocumentBadges';
import { useToast } from '@/components/ToastProvider';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { apiFetch } from '@/lib/api';
import type { DocumentItem } from '@/lib/types';
import { useAiStatus } from '@/lib/useAiStatus';
import { useUser } from '@/lib/useUser';

type StatusFilter = 'all' | DocumentStatus;

export default function DocumentsPage() {
  const { user, loading: authLoading } = useUser();
  const aiStatus = useAiStatus();
  const { toast } = useToast();
  const uploadsDisabled = aiStatus !== null && !aiStatus.embeddings;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Confirmation Modals
  const [pendingDelete, setPendingDelete] = useState<DocumentItem | null>(null);
  const [pendingReplaceFile, setPendingReplaceFile] = useState<File | null>(null);

  const fetchDocuments = useCallback(async () => {
    try {
      const data = await apiFetch<{ documents: DocumentItem[] }>('/api/documents');
      setDocuments(data.documents);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load documents');
    } finally {
      setDocsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void fetchDocuments();
  }, [user, fetchDocuments]);

  const hasProcessing = documents.some((doc) => doc.status === 'processing');

  useEffect(() => {
    if (!user || !hasProcessing) return;
    const interval = setInterval(() => {
      void fetchDocuments();
    }, 2000);
    return () => clearInterval(interval);
  }, [user, hasProcessing, fetchDocuments]);

  const counts = useMemo(() => {
    let ready = 0;
    let processing = 0;
    let failed = 0;
    let totalPages = 0;
    for (const d of documents) {
      if (d.status === 'ready') ready++;
      else if (d.status === 'processing') processing++;
      else if (d.status === 'failed') failed++;
      if (typeof d.pages === 'number') totalPages += d.pages;
    }
    return { all: documents.length, ready, processing, failed, totalPages };
  }, [documents]);

  const filteredDocuments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (statusFilter !== 'all' && doc.status !== statusFilter) return false;
      return doc.filename.toLowerCase().includes(q);
    });
  }, [documents, searchQuery, statusFilter]);

  async function uploadFileConfirmed(file: File) {
    setError('');
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const data = await apiFetch<{
        document: DocumentItem;
        replaced?: boolean;
        unchanged?: boolean;
        staged?: boolean;
      }>('/api/documents', {
        method: 'POST',
        body: formData,
      });

      // A staged new version is listed next to the live one, which stays in use until it is ready.
      setDocuments((prev) => [
        data.document,
        ...prev.filter(
          (d) => d.id !== data.document.id && (d.filename !== data.document.filename || (data.staged && !d.replacesId)),
        ),
      ]);

      if (data.unchanged) {
        toast(`${data.document.filename} is unchanged and already indexed.`, 'info');
      } else if (data.staged) {
        toast(`Indexing a new version of ${data.document.filename}. The current version stays in use until it is ready.`, 'success');
      } else if (data.replaced) {
        toast(`Replaced ${data.document.filename} — indexing new version.`, 'success');
      } else {
        toast(`Uploaded ${data.document.filename} — indexing started.`, 'success');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleSelectedFile(file: File) {
    setError('');
    const trimmedName = file.name.trim();
    const alreadyExists = documents.some((doc) => doc.filename === trimmedName);
    if (alreadyExists) {
      setPendingReplaceFile(file);
      return;
    }
    void uploadFileConfirmed(file);
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      handleSelectedFile(file);
    }
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (!uploadsDisabled) setDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (uploadsDisabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleSelectedFile(file);
    }
  }

  async function handleRetry(doc: DocumentItem) {
    setError('');
    setRetryingId(doc.id);
    try {
      const data = await apiFetch<{ document: DocumentItem }>(`/api/documents/${doc.id}/retry`, {
        method: 'POST',
      });
      setDocuments((prev) => prev.map((d) => (d.id === doc.id ? data.document : d)));
      toast(`Queued ${doc.filename} for reprocessing.`, 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setRetryingId(null);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setError('');
    setDeletingId(target.id);
    try {
      const query = target.replacesId ? '?staged=true' : '';
      const { deletedDocumentIds } = await apiFetch<{ deletedDocumentIds: string[] }>(`/api/documents/${target.id}${query}`, {
        method: 'DELETE',
      });
      setDocuments((prev) => prev.filter((d) => !deletedDocumentIds.includes(d.id)));
      setPendingDelete(null);
      toast(target.replacesId ? `Discarded the replacement for ${target.filename}.` : `Deleted ${target.filename}.`, 'info');
    } catch (err: unknown) {
      setPendingDelete(null);
      await fetchDocuments();
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  }

  if (authLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-6">
        <div className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
          Loading document library…
        </div>
      </main>
    );
  }

  const filterTabs: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'ready', label: 'Ready', count: counts.ready },
    { id: 'processing', label: 'Processing', count: counts.processing },
    { id: 'failed', label: 'Failed', count: counts.failed },
  ];

  return (
    <WorkspaceShell
      email={user.email}
      docCount={documents.length}
      documents={documents}
      onUploadClick={() => fileInputRef.current?.click()}
      mobileHeaderTitle="Document Library"
    >
      <main className="vl-scroll flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* Page Header */}
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
            className="flex flex-wrap items-end justify-between gap-4"
          >
            <div>
              <h1 className="font-serif text-2xl font-medium tracking-tight text-[var(--text-primary)] sm:text-[28px]">
                Document Library
              </h1>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Upload private PDF, TXT, or Markdown files up to 25 MB. Re-uploading a filename replaces the previous version.
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Files are stored only on this machine. To index and answer, document text is sent to Google Gemini
                (embeddings, summaries, and the passages used for each answer); other users never see it.
              </p>
            </div>
            {counts.ready > 0 && (
              <Link
                href="/chat"
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 text-xs font-medium text-[var(--accent-text)] transition-all hover:bg-[var(--accent)] hover:text-white active:scale-[0.98]"
              >
                <MessageSquareText className="h-3.5 w-3.5" />
                Chat with {counts.ready} ready {counts.ready === 1 ? 'doc' : 'docs'}
              </Link>
            )}
          </motion.div>

          <AiStatusBanner status={aiStatus} />

          {/* Live Workspace Summary Strip (real counts from uploaded documents) */}
          {!docsLoading && documents.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[
                { label: 'Total Documents', value: String(counts.all), note: 'Stored in your private workspace' },
                { label: 'Ready for Q&A', value: String(counts.ready), note: counts.processing > 0 ? `${counts.processing} currently indexing` : 'Indexed & citation-ready' },
                { label: 'Indexed Pages', value: String(counts.totalPages), note: 'Extracted across uploaded files' },
              ].map((stat, idx) => (
                <motion.div
                  key={stat.label}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.22, delay: idx * 0.05 }}
                  whileHover={{ y: -2 }}
                  className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-3.5 shadow-2xs transition-colors hover:border-[var(--border-strong)]"
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {stat.label}
                  </p>
                  <p className="mt-1 font-serif text-2xl font-medium text-[var(--text-primary)]">
                    {stat.value}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">{stat.note}</p>
                </motion.div>
              ))}
            </div>
          )}

          {/* Animated Drag-and-Drop Upload Zone */}
          <motion.div
            animate={{ scale: dragging ? 1.01 : 1 }}
            transition={{ type: 'spring', stiffness: 400, damping: 28 }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-9 text-center transition-colors ${
              dragging
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]/80 shadow-sm'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md"
              onChange={handleFileChange}
              disabled={uploading || uploadsDisabled}
              className="hidden"
            />

            <motion.span
              animate={{ y: dragging ? -4 : 0 }}
              transition={{ type: 'spring', stiffness: 360, damping: 20 }}
              className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--accent)] ring-1 ring-[var(--border-default)]"
            >
              {uploading ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <CloudUpload className="h-5 w-5" />
              )}
            </motion.span>

            <p className="mt-3.5 text-sm font-semibold text-[var(--text-primary)]">
              {uploadsDisabled
                ? 'Uploads are disabled until AI keys are configured'
                : uploading
                  ? 'Uploading document…'
                  : dragging
                    ? 'Drop your file to start indexing'
                    : 'Drag and drop a file here, or browse'}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Private per-user workspace indexing with verifiable page and section citations
            </p>

            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
              {['PDF', 'TXT', 'MD', 'Max 25 MB'].map((tag) => (
                <span
                  key={tag}
                  className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  {tag}
                </span>
              ))}
            </div>

            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              disabled={uploading || uploadsDisabled}
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {uploading ? 'Uploading…' : 'Choose file'}
            </motion.button>
          </motion.div>

          {/* Error Alert */}
          <AnimatePresence>
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                role="alert"
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-4 py-3 text-sm text-[var(--status-failed-text)]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setError('')}
                  aria-label="Dismiss error"
                  className="rounded-md p-1 text-red-600 hover:bg-red-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Search & Spring-Animated Status Filter Toolbar */}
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

          {/* Document List */}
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
                                onClick={() => fileInputRef.current?.click()}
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
        </div>
      </main>

      {/* Replace Confirmation Modal */}
      <ConfirmModal
        open={pendingReplaceFile !== null}
        title={`Replace ${pendingReplaceFile?.name ?? 'document'}?`}
        description="Uploading a file with the same name atomically replaces the previous version. The old version's index entries will be removed and its excerpts scrubbed from saved chat citations."
        confirmLabel="Replace document"
        variant="primary"
        loading={uploading}
        onConfirm={() => {
          const file = pendingReplaceFile;
          setPendingReplaceFile(null);
          if (file) void uploadFileConfirmed(file);
        }}
        onCancel={() => {
          setPendingReplaceFile(null);
          if (fileInputRef.current) fileInputRef.current.value = '';
        }}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={pendingDelete !== null}
        title={pendingDelete?.replacesId ? `Discard replacement for ${pendingDelete.filename}?` : `Delete ${pendingDelete?.filename ?? 'document'}?`}
        description={pendingDelete?.replacesId
          ? 'This removes the replacement upload. The current document stays in your library.'
          : 'This permanently removes the document, any pending replacement, and saved chat answers that used any version.'}
        confirmLabel={pendingDelete?.replacesId ? 'Discard replacement' : 'Delete permanently'}
        variant="destructive"
        loading={deletingId !== null}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </WorkspaceShell>
  );
}
