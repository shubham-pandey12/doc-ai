import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/ToastProvider';
import { apiFetch } from '@/lib/api';
import type { ChatMessage, DocumentItem } from '@/lib/types';
import type { useUser } from '@/lib/useUser';

export function useChatWorkspace(user: ReturnType<typeof useUser>['user'], initialDocParam: string | null) {
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [docParamApplied, setDocParamApplied] = useState(false);

  const [initialLoading, setInitialLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceAttempt, setWorkspaceAttempt] = useState(0);
  const workspaceReady = !initialLoading && !workspaceError;

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'citations' | 'documents'>('citations');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<number | null>(null);

  const readyDocs = useMemo(
    () => documents.filter((d) => d.status === 'ready'),
    [documents],
  );
  const processingDocs = useMemo(
    () => documents.filter((d) => d.status === 'processing'),
    [documents],
  );

  const loadInitialData = useCallback(async (signal: AbortSignal) => {
    try {
      const [docsRes, historyRes] = await Promise.all([
        apiFetch<{ documents: DocumentItem[] }>('/api/documents', { signal }),
        apiFetch<{ messages: ChatMessage[] }>('/api/chat/history', { signal }),
      ]);
      if (signal.aborted) return;
      setDocuments(docsRes.documents);
      setMessages(historyRes.messages);

      const latestCited = [...historyRes.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.sources.length > 0);
      if (latestCited) {
        setSelectedMessageId(latestCited.id);
        setActiveCitation(latestCited.sources[0]?.n ?? null);
      }
    } catch (err: unknown) {
      if (!signal.aborted) setWorkspaceError(err instanceof Error ? err.message : 'Failed to load workspace');
    } finally {
      if (!signal.aborted) setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    void loadInitialData(controller.signal);
    return () => controller.abort();
  }, [user, loadInitialData, workspaceAttempt]);

  function retryWorkspace() {
    setInitialLoading(true);
    setWorkspaceError('');
    setWorkspaceAttempt((previous) => previous + 1);
  }

  useEffect(() => {
    if (docParamApplied || !initialDocParam || readyDocs.length === 0) return;
    const match = readyDocs.find((d) => d.id === initialDocParam);
    if (match) {
      setSelectedDocIds([match.id]);
    }
    setDocParamApplied(true);
  }, [docParamApplied, initialDocParam, readyDocs]);

  useEffect(() => {
    if (!user || processingDocs.length === 0) return;
    const interval = setInterval(() => {
      apiFetch<{ documents: DocumentItem[] }>('/api/documents')
        .then((res) => setDocuments(res.documents))
        .catch(() => {});
    }, 2500);
    return () => clearInterval(interval);
  }, [user, processingDocs.length]);

  const refreshDocuments = useCallback(() => {
    return apiFetch<{ documents: DocumentItem[] }>('/api/documents')
      .then((res) => {
        setDocuments(res.documents);
        const live = new Set(res.documents.filter((d) => d.status === 'ready').map((d) => d.id));
        setSelectedDocIds((prev) => {
          const kept = prev.filter((id) => live.has(id));
          if (kept.length === prev.length) return prev;
          // An empty selection means "all documents".
          if (kept.length === 0) toast('The documents you selected were removed. Questions now search all documents.', 'info');
          return kept;
        });
      })
      .catch(() => {});
  }, [toast]);

  // Documents changed in another tab (deleted, replaced, newly ready): refresh when the user returns.
  useEffect(() => {
    if (!user || !workspaceReady) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshDocuments();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [user, workspaceReady, refreshDocuments]);

  useEffect(() => {
    if (!mobileInspectorOpen) return;
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') setMobileInspectorOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileInspectorOpen]);

  const activeMessage = useMemo(() => {
    if (selectedMessageId) {
      const found = messages.find((m) => m.id === selectedMessageId);
      if (found) return found;
    }
    return [...messages]
      .reverse()
      .find((m) => m.role === 'assistant' && m.sources.length > 0);
  }, [messages, selectedMessageId]);

  const activeSources = activeMessage?.sources ?? [];

  function toggleDocScope(id: string) {
    setSelectedDocIds((prev) => {
      if (prev.length === 0) {
        const remaining = readyDocs.filter((d) => d.id !== id).map((d) => d.id);
        return remaining.length === 0 ? [] : remaining;
      }
      if (prev.includes(id)) {
        // Unticking the last selected document would mean "no documents", which the API reads
        // as "all documents": keep at least one selected (use "Reset to all documents" instead).
        return prev.length === 1 ? prev : prev.filter((d) => d !== id);
      }
      const next = [...prev, id];
      return next.length === readyDocs.length ? [] : next;
    });
  }

  function handleInspectCitation(message: ChatMessage, citationNumber: number) {
    setSelectedMessageId(message.id);
    setActiveCitation(citationNumber);
    setInspectorTab('citations');
    setInspectorOpen(true);
    setMobileInspectorOpen(true);
  }

  function handleOpenSources(message: ChatMessage) {
    setSelectedMessageId(message.id);
    setActiveCitation(message.sources[0]?.n ?? null);
    setInspectorTab('citations');
    setInspectorOpen(true);
    setMobileInspectorOpen(true);
  }

  function selectAnswer(message: ChatMessage) {
    if (message.sources.length > 0) {
      setSelectedMessageId(message.id);
      setActiveCitation(message.sources[0]?.n ?? null);
      setInspectorTab('citations');
    }
  }

  function clearCitationSelection() {
    setSelectedMessageId(null);
    setActiveCitation(null);
  }

  function openDocumentScope() {
    setInspectorTab('documents');
    setInspectorOpen(true);
    setMobileInspectorOpen(true);
  }

  function resetDocScope() {
    setSelectedDocIds([]);
  }

  return {
    messages, setMessages, documents, selectedDocIds, readyDocs, processingDocs,
    initialLoading, workspaceError, workspaceReady, retryWorkspace, refreshDocuments,
    activeMessage, activeSources, activeCitation, setActiveCitation, inspectorTab, setInspectorTab,
    inspectorOpen, setInspectorOpen, mobileInspectorOpen, setMobileInspectorOpen,
    selectAnswer, clearCitationSelection, openDocumentScope, toggleDocScope, resetDocScope,
    handleInspectCitation, handleOpenSources,
  };
}
