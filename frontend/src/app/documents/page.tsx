'use client';

import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, MessageSquareText, X } from 'lucide-react';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { ConfirmModal } from '@/components/ConfirmModal';
import { SessionGate } from '@/components/SessionGate';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { DocumentTable } from '@/components/documents/DocumentTable';
import { UploadDropzone } from '@/components/documents/UploadDropzone';
import { useAiStatus } from '@/lib/useAiStatus';
import { useDocuments } from '@/lib/useDocuments';
import { useUser } from '@/lib/useUser';

export default function DocumentsPage() {
  const { user, loading: authLoading, error: authError, retry: retrySession } = useUser();
  const aiStatus = useAiStatus(!!user);
  const uploadsDisabled = aiStatus !== null && !aiStatus.embeddings;
  const {
    documents, docsLoading, uploading, retryingId, deletingId, error, setError, counts, fileInputRef,
    pendingDelete, setPendingDelete, pendingReplaceFile, setPendingReplaceFile, uploadFileConfirmed,
    handleSelectedFile, handleRetry, confirmDelete,
  } = useDocuments(user);

  if (authLoading || !user) {
    return <SessionGate loadingLabel="Loading document library…" error={authError} onRetry={retrySession} />;
  }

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

          <UploadDropzone
            fileInputRef={fileInputRef}
            uploading={uploading}
            uploadsDisabled={uploadsDisabled}
            handleSelectedFile={handleSelectedFile}
          />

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

          <DocumentTable
            documents={documents}
            counts={counts}
            docsLoading={docsLoading}
            uploading={uploading}
            uploadsDisabled={uploadsDisabled}
            retryingId={retryingId}
            deletingId={deletingId}
            openFilePicker={() => fileInputRef.current?.click()}
            handleRetry={handleRetry}
            setPendingDelete={setPendingDelete}
          />
        </div>
      </main>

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
