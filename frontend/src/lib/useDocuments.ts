import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/ToastProvider';
import { apiFetch } from '@/lib/api';
import type { DocumentItem } from '@/lib/types';
import type { useUser } from '@/lib/useUser';

export function useDocuments(user: ReturnType<typeof useUser>['user']) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState('');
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

  /**
   * One file, or several dropped or picked at once. New files upload one after another. A file
   * whose name already exists asks before replacing; with several files, that one waits until the end.
   */
  async function handleSelectedFile(selected: File | File[]) {
    setError('');
    const files = Array.isArray(selected) ? selected : [selected];
    const exists = (file: File) => documents.some((doc) => doc.filename === file.name.trim());
    const replacements = files.filter(exists);
    for (const file of files.filter((f) => !exists(f))) await uploadFileConfirmed(file);
    if (replacements.length > 0) setPendingReplaceFile(replacements[0]!);
    if (replacements.length > 1) {
      toast(`${replacements.length - 1} more file(s) already exist. Upload them one at a time to replace them.`, 'info');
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

  return {
    documents, docsLoading, uploading, retryingId, deletingId, error, setError, counts, fileInputRef,
    pendingDelete, setPendingDelete, pendingReplaceFile, setPendingReplaceFile, uploadFileConfirmed,
    handleSelectedFile, handleRetry, confirmDelete, fetchDocuments,
  };
}
