'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { AppHeader } from '@/components/AppHeader';
import { apiFetch } from '@/lib/api';
import { useAiStatus } from '@/lib/useAiStatus';
import { useUser } from '@/lib/useUser';

interface DocumentItem {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
  pages: number | null;
  summary: string | null;
  error: string | null;
  createdAt: number;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function StatusBadge({ status }: { status: DocumentItem['status'] }) {
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-200">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        Processing…
      </span>
    );
  }
  if (status === 'ready') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
        Ready
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-200">
      Failed
    </span>
  );
}

export default function DocumentsPage() {
  const { user, loading: authLoading } = useUser();
  const aiStatus = useAiStatus();
  const uploadsDisabled = aiStatus !== null && !aiStatus.embeddings;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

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

  async function handleFile(file: File) {
    setError('');
    const trimmedName = file.name.trim();
    const alreadyExists = documents.some((doc) => doc.filename === trimmedName);
    if (alreadyExists) {
      const confirmed = window.confirm(
        `Replace ${trimmedName}? The old version will be deleted and no longer used for answers.`,
      );
      if (!confirmed) return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const data = await apiFetch<{ document: DocumentItem }>('/api/documents', {
        method: 'POST',
        body: formData,
      });
      setDocuments((prev) => [
        data.document,
        ...prev.filter((d) => d.filename !== data.document.filename),
      ]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      void handleFile(file);
    }
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(true);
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
      void handleFile(file);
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
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setRetryingId(null);
    }
  }

  async function handleDelete(doc: DocumentItem) {
    const confirmed = window.confirm(
      `Delete ${doc.filename}? This permanently removes the file and everything extracted from it.`,
    );
    if (!confirmed) return;

    setError('');
    setDeletingId(doc.id);
    try {
      await apiFetch<{ ok: boolean }>(`/api/documents/${doc.id}`, {
        method: 'DELETE',
      });
      setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  }

  if (authLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-sm text-neutral-500">Loading...</p>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-50">
      <AppHeader email={user.email} />

      <main className="mx-auto max-w-4xl space-y-6 px-6 py-8">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Your documents
          </h1>
          <p className="mt-1 text-sm text-neutral-500">
            Upload PDF, TXT or Markdown files (max 25 MB). Re-uploading a filename replaces the previous version.
          </p>
        </div>

        <AiStatusBanner status={aiStatus} />

        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            dragging
              ? 'border-neutral-900 bg-neutral-100'
              : 'border-neutral-300 bg-white hover:border-neutral-400'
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
          <p className="text-sm font-medium text-neutral-800">
            {uploadsDisabled
              ? 'Uploads are disabled until the AI keys are configured'
              : uploading
                ? 'Uploading document…'
                : 'Drag and drop a PDF, TXT or Markdown file here'}
          </p>
          <p className="mt-1 text-xs text-neutral-500">or</p>
          <button
            type="button"
            disabled={uploading || uploadsDisabled}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {uploading && (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            )}
            {uploading ? 'Uploading…' : 'Choose file'}
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-600">
            {error}
          </p>
        )}

        <section className="rounded-xl border border-neutral-200 bg-white shadow-sm">
          {docsLoading ? (
            <div className="p-8 text-center text-sm text-neutral-500">
              Loading documents…
            </div>
          ) : documents.length === 0 ? (
            <div className="p-8 text-center text-sm text-neutral-500">
              Upload a PDF or text file to get started.
            </div>
          ) : (
            <ul className="divide-y divide-neutral-200">
              {documents.map((doc) => (
                <li key={doc.id} className="p-5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="truncate text-sm font-semibold text-neutral-900">
                          {doc.filename}
                        </span>
                        <StatusBadge status={doc.status} />
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-neutral-500">
                        <span>Uploaded {formatDate(doc.createdAt)}</span>
                        {doc.pages !== null && (
                          <span>
                            {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                          </span>
                        )}
                      </div>

                      {doc.status === 'ready' && doc.summary && (
                        <p className="mt-2.5 text-sm leading-relaxed text-neutral-700">
                          {doc.summary}
                        </p>
                      )}

                      {doc.status === 'failed' && doc.error && (
                        <p className="mt-2.5 text-sm text-red-600">{doc.error}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                    {doc.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(doc)}
                        disabled={retryingId === doc.id || uploadsDisabled}
                        title={uploadsDisabled ? 'Configure the AI keys first' : 'Process this file again'}
                        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {retryingId === doc.id ? 'Retrying…' : 'Retry'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDelete(doc)}
                      disabled={deletingId === doc.id}
                      className="shrink-0 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                    >
                      {deletingId === doc.id ? 'Deleting…' : 'Delete'}
                    </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
