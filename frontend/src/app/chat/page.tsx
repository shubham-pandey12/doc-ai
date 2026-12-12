'use client';

import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowUp,
  BookOpen,
  Calculator,
  FileText,
  ListTree,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { ConfirmModal } from '@/components/ConfirmModal';
import { FileTypeBadge } from '@/components/DocumentBadges';
import { SessionGate } from '@/components/SessionGate';
import { useToast } from '@/components/ToastProvider';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { MessageCard } from '@/components/chat/MessageCard';
import { SourceInspectorPanel } from '@/components/chat/SourceInspectorPanel';
import { ApiError, apiFetch, apiStream } from '@/lib/api';
import type { ChatMessage, DocumentItem } from '@/lib/types';
import { useAiStatus } from '@/lib/useAiStatus';
import { useUser } from '@/lib/useUser';

type ChatRequest = { question: string; documentIds?: string[] };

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
// They advance once and stay on the last line, so a slow answer never loops back to the start.
const THINKING_LINES = [
  'Reading your documents…',
  'Finding the right pages…',
  'Double-checking the facts…',
  'Almost there…',
];

function RetrievalThinkingCard({ label }: { label?: string | null }) {
  const [lineIdx, setLineIdx] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setLineIdx((i) => Math.min(i + 1, THINKING_LINES.length - 1));
    }, 2400);
    return () => clearInterval(id);
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.22 }}
      className="flex justify-start"
    >
      <div
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-3 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-5 py-4 shadow-xs"
      >
        <span className="inline-flex items-center gap-1.5" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <motion.span
              key={i}
              className="h-2 w-2 rounded-full bg-[var(--accent)]"
              animate={{ y: [0, -5, 0], opacity: [0.4, 1, 0.4] }}
              transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut', delay: i * 0.15 }}
            />
          ))}
        </span>
        <AnimatePresence mode="wait">
          <motion.span
            key={label ?? lineIdx}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2 }}
            className="text-[14px] text-[var(--text-primary)]"
          >
            {label ?? THINKING_LINES[lineIdx]}
          </motion.span>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

interface TypingState {
  target: string;
  shown: number;
  frame: number;
  lastPaint: number;
  waiters: (() => void)[];
  listener: ((text: string) => void) | null;
}

const noop = () => {};
const CITATION_MARKS = /\s*\[\d+(?:\s*[,;]\s*\d+)*\]?$|\s*\[\d+(?:\s*[,;]\s*\d+)*\]/g;

/** The answer being typed. Owns its text so each typed step re-renders this card, not the whole page. */
function DraftAnswer({ typing, onGrow }: { typing: { current: TypingState }; onGrow: () => void }) {
  const [text, setText] = useState(() => typing.current.target.slice(0, typing.current.shown));
  useEffect(() => {
    const t = typing.current;
    t.listener = setText;
    return () => {
      t.listener = null;
    };
  }, [typing]);
  useLayoutEffect(onGrow, [text, onGrow]);
  const message = useMemo<ChatMessage>(
    () => ({ id: 'draft', role: 'assistant', content: text.replace(CITATION_MARKS, ''), sources: [] }),
    [text],
  );
  return (
    <MessageCard message={message} isSelectedMessage={false} activeCitation={null} onInspectCitation={noop} onOpenSources={noop} />
  );
}

function ChatWorkspaceInner() {
  const { user, loading: authLoading, error: authError, retry: retrySession } = useUser();
  const aiStatus = useAiStatus(!!user);
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const initialDocParam = searchParams.get('doc');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [docParamApplied, setDocParamApplied] = useState(false);

  const [initialLoading, setInitialLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceAttempt, setWorkspaceAttempt] = useState(0);
  const workspaceReady = !initialLoading && !workspaceError;
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  // Whether streamed text has started. The text itself lives in DraftAnswer so typing re-renders only that card.
  const [hasDraft, setHasDraft] = useState(false);
  // Streamed text is revealed at a steady typing pace: the model sends ~100 characters at a time,
  // which would otherwise appear in a few jumps. The pace speeds up when text piles up.
  const typing = useRef<TypingState>({ target: '', shown: 0, frame: 0, lastPaint: 0, waiters: [], listener: null });

  function typeTick(now: number) {
    const t = typing.current;
    const remaining = t.target.length - t.shown;
    if (remaining <= 0) {
      t.frame = 0;
      t.listener?.(t.target);
      t.waiters.splice(0).forEach((resolve) => resolve());
      return;
    }
    t.shown += Math.max(2, Math.ceil(remaining / 40));
    // Re-parsing the markdown every frame is costly: paint at most every ~50ms.
    if (now - t.lastPaint >= 50 || t.shown >= t.target.length) {
      t.lastPaint = now;
      t.listener?.(t.target.slice(0, t.shown));
    }
    t.frame = requestAnimationFrame(typeTick);
  }

  function typeAppend(text: string) {
    const t = typing.current;
    if (!t.target) setHasDraft(true);
    t.target += text;
    if (!t.frame) t.frame = requestAnimationFrame(typeTick);
  }

  function typeReset() {
    const t = typing.current;
    if (t.frame) cancelAnimationFrame(t.frame);
    t.target = '';
    t.shown = 0;
    t.frame = 0;
    t.waiters.splice(0).forEach((resolve) => resolve());
    t.listener?.('');
    setHasDraft(false);
  }

  /** Resolves once every received character is on screen. */
  function typeFinished(): Promise<void> {
    const t = typing.current;
    if (!t.frame || t.shown >= t.target.length) return Promise.resolve();
    return new Promise((resolve) => t.waiters.push(resolve));
  }
  const [clearing, setClearing] = useState(false);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [failedRequest, setFailedRequest] = useState<ChatRequest | null>(null);

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'citations' | 'documents'>('citations');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<number | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // True while the user is at (or near) the bottom of the conversation; scrolling up turns following off.
  const followRef = useRef(true);
  // Answers that replace a streamed draft already on screen: shown without the fade-in.
  const streamedIds = useRef(new Set<string>());
  /** Suggestions that arrived before their answer was added to the list. */
  const lateFollowUps = useRef(new Map<string, string[]>());
  const followBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, []);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [initialLoading]);

  // A new message (yours, or the finished answer) always brings the view to the bottom.
  useEffect(() => {
    followRef.current = true;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  // Give focus back to the input once an answer is done.
  const wasSending = useRef(false);
  useEffect(() => {
    if (wasSending.current && !sending) textareaRef.current?.focus();
    wasSending.current = sending;
  }, [sending]);

  useEffect(() => {
    if (!mobileInspectorOpen) return;
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') setMobileInspectorOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileInspectorOpen]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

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

  async function submitQuestion(overrideText?: string, retry?: ChatRequest) {
    const question = (retry?.question ?? overrideText ?? input).trim();
    if (!question || sending || !workspaceReady) return;
    const request = retry ?? { question, documentIds: selectedDocIds.length ? [...selectedDocIds] : undefined };

    setError('');
    setFailedRequest(null);
    setSending(true);

    const optimisticUserMsg: ChatMessage = {
      id: `temp-${Date.now()}`,
      role: 'user',
      content: question,
      sources: [],
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    if (!overrideText) setInput((draft) => !retry || draft.trim() === question ? '' : draft);

    try {
      const res = await apiStream<{ message: ChatMessage }>('/api/chat/stream', request, undefined, (event, data) => {
        if (event === 'status') {
          setLiveStatus(typeof data.label === 'string' ? data.label : null);
          typeReset();
        } else if (event === 'followups') {
          // Arrives after the answer, possibly before it has finished typing out.
          const id = typeof data.messageId === 'string' ? data.messageId : '';
          const followUps = Array.isArray(data.followUps) ? data.followUps.filter((q): q is string => typeof q === 'string') : [];
          if (!id || followUps.length === 0) return;
          lateFollowUps.current.set(id, followUps);
          setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, followUps } : m)));
        } else if (typeof data.text === 'string') {
          typeAppend(data.text);
        }
      });
      await typeFinished();

      if (typing.current.target) streamedIds.current.add(res.message.id);
      const early = lateFollowUps.current.get(res.message.id);
      setMessages((prev) => [...prev, early ? { ...res.message, followUps: early } : res.message]);
      if (res.message.sources.length > 0) {
        setSelectedMessageId(res.message.id);
        setActiveCitation(res.message.sources[0]?.n ?? null);
        setInspectorTab('citations');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send question');
      if (err instanceof ApiError && err.code === 'bad_selection') {
        void refreshDocuments();
        setInspectorTab('documents');
        setInspectorOpen(true);
        setMobileInspectorOpen(true);
      } else {
        setFailedRequest(request);
      }
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setInput((draft) => draft || question);
    } finally {
      setSending(false);
      setLiveStatus(null);
      typeReset();
    }
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submitQuestion();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!sending) void submitQuestion();
    }
  }

  async function confirmClearChat() {
    setClearing(true);
    setError('');
    setFailedRequest(null);
    try {
      await apiFetch<{ ok: boolean }>('/api/chat/history', { method: 'DELETE' });
      setMessages([]);
      setSelectedMessageId(null);
      setActiveCitation(null);
      setClearModalOpen(false);
      toast('Conversation cleared', 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear chat');
    } finally {
      setClearing(false);
    }
  }

  if (authLoading || !user) {
    return <SessionGate loadingLabel="Loading workspace…" error={authError} onRetry={retrySession} />;
  }

  const activeScopeCount =
    selectedDocIds.length === 0 ? readyDocs.length : selectedDocIds.length;
  const scopePillLabel = !workspaceReady
    ? (initialLoading ? 'Loading documents…' : 'Documents unavailable')
    : readyDocs.length === 0
      ? 'No ready documents'
      : selectedDocIds.length === 0
        ? `All ${readyDocs.length} ${readyDocs.length === 1 ? 'document' : 'documents'}`
        : `${selectedDocIds.length} of ${readyDocs.length} selected`;

  const sidebarContext = (
    <div className="border-t border-[var(--border-default)] pt-4">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Active Context
        </span>
        <span className="rounded-full bg-[var(--status-ready-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-ready-text)]">
          {readyDocs.length} Ready
        </span>
      </div>

      {readyDocs.length === 0 ? (
        <p className="px-1 text-xs leading-relaxed text-[var(--text-muted)]">
          {processingDocs.length > 0
            ? `${processingDocs.length} ${processingDocs.length === 1 ? 'file is' : 'files are'} still processing…`
            : 'Upload a PDF, TXT, or Markdown file to start querying.'}
        </p>
      ) : (
        <>
          <ul className="space-y-1">
            {readyDocs.map((doc) => {
              const checked =
                selectedDocIds.length === 0 || selectedDocIds.includes(doc.id);
              return (
                <li key={doc.id}>
                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p
                          className="truncate text-[12.5px] font-medium text-[var(--text-primary)]"
                          title={doc.filename}
                        >
                          {doc.filename}
                        </p>
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <FileTypeBadge filename={doc.filename} />
                          {doc.pages != null && (
                            <span>
                              {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDocScope(doc.id)}
                      aria-label={`Include ${doc.filename} in search`}
                      className="h-4 w-4 shrink-0 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                    />
                  </label>
                </li>
              );
            })}
          </ul>

          {selectedDocIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedDocIds([])}
              className="mt-2 px-2 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              Reset to all documents
            </button>
          )}
        </>
      )}
    </div>
  );

  const mobileSourcesButton = (
    <button
      type="button"
      onClick={() => setMobileInspectorOpen(true)}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
    >
      <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
      <span>Sources</span>
      {activeSources.length > 0 && (
        <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[11px] font-semibold text-[var(--accent)]">
          {activeSources.length}
        </span>
      )}
    </button>
  );

  return (
    <WorkspaceShell
      email={user.email}
      sidebarExtra={workspaceReady ? sidebarContext : undefined}
      docCount={workspaceReady ? documents.length : undefined}
      documents={documents}
      mobileHeaderTitle="Grounded Q&A"
      mobileHeaderRight={mobileSourcesButton}
    >
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
        <header className="hidden h-14 shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-canvas)] px-6 lg:flex">
          <div className="flex items-center gap-3">
            <h1 className="font-serif text-xl font-medium tracking-tight text-[var(--text-primary)]">
              Grounded Q&amp;A
            </h1>
            <button
              type="button"
              onClick={() => {
                setInspectorTab('documents');
                setInspectorOpen(true);
                setMobileInspectorOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  readyDocs.length > 0 ? 'bg-emerald-600' : 'bg-amber-500'
                }`}
              />
              {scopePillLabel}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setClearModalOpen(true)}
                disabled={clearing || sending}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear chat
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setInspectorOpen((v) => !v);
                setMobileInspectorOpen((v) => !v);
              }}
              aria-expanded={inspectorOpen}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] active:scale-[0.98]"
            >
              {inspectorOpen ? (
                <PanelRightClose className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              )}
              <span>Sources</span>
              {activeSources.length > 0 && (
                <span className="rounded bg-[var(--accent-soft)] px-1.5 text-[11px] font-semibold text-[var(--accent)]">
                  {activeSources.length}
                </span>
              )}
            </button>
          </div>
        </header>

        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2 lg:hidden">
          <button
            type="button"
            onClick={() => {
              setInspectorTab('documents');
              setMobileInspectorOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                readyDocs.length > 0 ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
            />
            {scopePillLabel}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setClearModalOpen(true)}
              disabled={clearing || sending}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-red-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
        </div>

        <div ref={scrollRef} className="vl-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
            <AiStatusBanner status={aiStatus} />

            <AnimatePresence>
              {(workspaceError || error) && (
                <motion.div
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-4 py-3 text-sm text-[var(--status-failed-text)]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{workspaceError || error}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {(workspaceError || failedRequest) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (workspaceError) retryWorkspace();
                          else if (failedRequest) void submitQuestion(undefined, failedRequest);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {workspaceError ? 'Retry loading workspace' : 'Retry'}
                      </button>
                    )}
                    {!workspaceError && (
                      <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setFailedRequest(null);
                      }}
                      aria-label="Dismiss error"
                      className="rounded-md p-1 text-red-600 hover:bg-red-100"
                    >
                      <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {initialLoading ? (
              <div className="space-y-4 py-4">
                <div className="ml-auto h-12 w-2/3 animate-pulse rounded-2xl bg-[var(--bg-hover)]" />
                <div className="h-40 w-full animate-pulse rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)]" />
              </div>
            ) : workspaceError ? null : readyDocs.length === 0 && messages.length === 0 ? (
              processingDocs.length > 0 ? (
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
                    {processingDocs.length}{' '}
                    {processingDocs.length === 1 ? 'document is' : 'documents are'} currently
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
              )
            ) : messages.length === 0 ? (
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
            ) : (
              messages.map((msg, idx) => (
                <MessageCard
                  key={msg.id}
                  message={msg}
                  isSelectedMessage={activeMessage?.id === msg.id}
                  activeCitation={activeCitation}
                  onInspectCitation={handleInspectCitation}
                  onOpenSources={handleOpenSources}
                  onAskFollowUp={idx === messages.length - 1 ? (q) => void submitQuestion(q) : undefined}
                  busy={sending}
                  animateIn={!streamedIds.current.has(msg.id)}
                />
              ))
            )}

            {/* No exit animation: a fading thinking card would sit above the draft and push it down. */}
            {sending && !hasDraft && <RetrievalThinkingCard label={liveStatus} />}
            {sending && hasDraft && <DraftAnswer key="draft" typing={typing} onGrow={followBottom} />}

            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 sm:px-6 sm:py-4">
          <form
            onSubmit={handleFormSubmit}
            className="mx-auto w-full max-w-3xl rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 shadow-sm transition-all focus-within:border-[var(--accent)] focus-within:shadow-md focus-within:ring-1 focus-within:ring-[var(--accent-border)]"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask about your documents…"
                aria-label="Ask about your documents"
                className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />

              <div className="flex shrink-0 items-center gap-1.5 pb-0.5">
                {readyDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setInspectorTab('documents');
                      setInspectorOpen(true);
                      setMobileInspectorOpen(true);
                    }}
                    title="Change document scope"
                    className="hidden items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:inline-flex"
                  >
                    <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                    {activeScopeCount} {activeScopeCount === 1 ? 'doc' : 'docs'}
                  </button>
                )}

                <motion.button
                  type="submit"
                  whileTap={{ scale: 0.93 }}
                  disabled={sending || !workspaceReady || !input.trim()}
                  aria-label="Send question"
                  className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {sending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4" />
                  )}
                </motion.button>
              </div>
            </div>
          </form>
          <p className="mx-auto mt-1.5 hidden max-w-3xl text-center text-[11px] text-[var(--text-muted)] sm:block">
            Enter to send · Shift+Enter for new line · Ctrl K to jump between documents
          </p>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {inspectorOpen && (
          <motion.aside
            key="desktop-inspector"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 380, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            className="hidden shrink-0 overflow-hidden border-l border-[var(--border-default)] xl:block"
          >
            <div className="h-full w-[380px]">
              <SourceInspectorPanel
                sources={activeSources}
                activeCitation={activeCitation}
                onSelectCitation={setActiveCitation}
                documents={documents}
                selectedDocIds={selectedDocIds}
                onToggleDoc={toggleDocScope}
                onResetDocs={() => setSelectedDocIds([])}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onClose={() => setInspectorOpen(false)}
              />
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {mobileInspectorOpen && (
          <motion.div
            key="mobile-inspector-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-40 flex justify-end xl:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Source Verification Drawer"
          >
            <div
              className="fixed inset-0 bg-[#1c1917]/40 backdrop-blur-[2px]"
              onClick={() => setMobileInspectorOpen(false)}
            />
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="relative z-10 h-full w-full max-w-md border-l border-[var(--border-default)] shadow-xl"
            >
              <SourceInspectorPanel
                sources={activeSources}
                activeCitation={activeCitation}
                onSelectCitation={setActiveCitation}
                documents={documents}
                selectedDocIds={selectedDocIds}
                onToggleDoc={toggleDocScope}
                onResetDocs={() => setSelectedDocIds([])}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onClose={() => setMobileInspectorOpen(false)}
                isDrawer
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <ConfirmModal
        open={clearModalOpen}
        title="Clear conversation history?"
        description="This permanently deletes all messages in your current chat thread. Your uploaded documents will not be affected."
        confirmLabel="Clear conversation"
        variant="destructive"
        loading={clearing}
        onConfirm={() => void confirmClearChat()}
        onCancel={() => setClearModalOpen(false)}
      />
    </WorkspaceShell>
  );
}

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-6">
          <div className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            Loading workspace…
          </div>
        </main>
      }
    >
      <ChatWorkspaceInner />
    </Suspense>
  );
}
