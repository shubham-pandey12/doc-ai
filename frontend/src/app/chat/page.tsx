'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { AppHeader } from '@/components/AppHeader';
import { apiFetch } from '@/lib/api';
import { useAiStatus } from '@/lib/useAiStatus';
import { useUser } from '@/lib/useUser';

interface CitationSource {
  n: number;
  documentId: string;
  filename: string;
  page: number | null;
  pageEnd?: number | null;
  section?: string;
  excerpt: string | null;
  deleted?: boolean;
  score?: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: CitationSource[];
  notFound: boolean;
  closestMatches?: CitationSource[];
  createdAt?: number;
}

interface DocumentOption {
  id: string;
  filename: string;
  status: 'processing' | 'ready' | 'failed';
}

function AssistantContent({
  content,
  validNumbers,
  onClickChip,
}: {
  content: string;
  validNumbers: Set<number>;
  onClickChip: (n: number) => void;
}) {
  const parts = content.split(/(\[\d+\])/g);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed">
      {parts.map((part, idx) => {
        const match = /^\[(\d+)\]$/.exec(part);
        if (match) {
          const n = Number(match[1]);
          if (validNumbers.has(n)) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onClickChip(n)}
                className="mx-0.5 inline-flex items-center rounded bg-neutral-200 px-1.5 py-0.5 align-baseline text-xs font-semibold text-neutral-800 hover:bg-neutral-900 hover:text-white"
                title={`View source [${n}]`}
              >
                [{n}]
              </button>
            );
          }
        }
        return <span key={idx}>{part}</span>;
      })}
    </div>
  );
}

function AssistantMessageCard({ message }: { message: ChatMessage }) {
  const [expandedSources, setExpandedSources] = useState<Set<number>>(new Set());
  const [highlightedSource, setHighlightedSource] = useState<number | null>(null);
  const [showClosest, setShowClosest] = useState(false);

  const validNumbers = new Set(message.sources.map((s) => s.n));

  function toggleSource(n: number) {
    setExpandedSources((prev) => {
      const next = new Set(prev);
      if (next.has(n)) {
        next.delete(n);
      } else {
        next.add(n);
      }
      return next;
    });
  }

  function handleChipClick(n: number) {
    setExpandedSources((prev) => new Set(prev).add(n));
    setHighlightedSource(n);
  }

  return (
    <div
      className={`max-w-[85%] rounded-2xl border px-4 py-3 shadow-xs ${
        message.notFound
          ? 'border-amber-200 bg-amber-50/70 text-amber-950'
          : 'border-neutral-200 bg-white text-neutral-900'
      }`}
    >
      <AssistantContent
        content={message.content}
        validNumbers={validNumbers}
        onClickChip={handleChipClick}
      />

      {message.sources.length > 0 && (
        <div className="mt-3 border-t border-neutral-100 pt-2.5">
          <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
            Sources
          </p>
          <ul className="mt-1.5 space-y-1.5">
            {message.sources.map((src) => {
              const isExpanded = expandedSources.has(src.n);
              const isHighlighted = highlightedSource === src.n;
              return (
                <li
                  key={`${src.n}-${src.documentId}`}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                    isHighlighted
                      ? 'border-neutral-900 bg-neutral-50'
                      : 'border-neutral-200 bg-neutral-50/50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleSource(src.n)}
                    className="flex w-full items-center justify-between gap-2 text-left"
                  >
                    <span className="font-medium text-neutral-800">
                      <span className="mr-1.5 inline-block rounded bg-neutral-200 px-1 py-0.5 text-[11px] font-semibold text-neutral-800">
                        [{src.n}]
                      </span>
                      {src.filename}
                      {src.section ? ` · ${src.section}` : ''}
                    {src.page != null ? (src.pageEnd != null && src.pageEnd !== src.page ? ` · pages ${src.page}–${src.pageEnd}` : ` · page ${src.page}`) : ''}
                    </span>
                    <span className="shrink-0 text-[11px] text-neutral-500">
                      {src.deleted ? 'Deleted' : isExpanded ? 'Hide' : 'Excerpt'}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="mt-2 border-t border-neutral-200 pt-2">
                      {src.deleted || src.excerpt === null ? (
                        <p className="italic text-neutral-400">Source deleted</p>
                      ) : (
                        <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-neutral-700">
                          {src.excerpt}
                        </pre>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {message.notFound && message.closestMatches && message.closestMatches.length > 0 && (
        <div className="mt-3 border-t border-amber-200/80 pt-2">
          <button
            type="button"
            onClick={() => setShowClosest((v) => !v)}
            className="text-xs font-medium text-amber-800 underline hover:text-amber-950"
          >
            {showClosest
              ? 'Hide closest matches'
              : `Closest matches (${message.closestMatches.length})`}
          </button>

          {showClosest && (
            <ul className="mt-2 space-y-1.5">
              {message.closestMatches.map((m, i) => (
                <li
                  key={`${m.documentId}-${i}`}
                  className="rounded-lg border border-amber-200 bg-white px-2.5 py-2 text-xs text-neutral-700"
                >
                  <div className="font-medium text-neutral-800">
                    {m.filename}
                    {m.section ? ` · ${m.section}` : ''}
                    {m.page != null ? (m.pageEnd != null && m.pageEnd !== m.page ? ` · pages ${m.page}–${m.pageEnd}` : ` · page ${m.page}`) : ''}
                    {typeof m.score === 'number' ? ` (score ${m.score.toFixed(2)})` : ''}
                  </div>
                  {m.deleted || m.excerpt === null ? (
                    <p className="mt-1 italic text-neutral-400">Source deleted</p>
                  ) : (
                    <pre className="mt-1 whitespace-pre-wrap font-sans text-xs leading-relaxed text-neutral-600">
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
  );
}

export default function ChatPage() {
  const { user, loading: authLoading } = useUser();
  const aiStatus = useAiStatus();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [readyDocs, setReadyDocs] = useState<DocumentOption[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);

  const [initialLoading, setInitialLoading] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');

  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadInitialData = useCallback(async () => {
    try {
      const [docsRes, historyRes] = await Promise.all([
        apiFetch<{ documents: DocumentOption[] }>('/api/documents'),
        apiFetch<{ messages: ChatMessage[] }>('/api/chat/history'),
      ]);
      setReadyDocs(docsRes.documents.filter((d) => d.status === 'ready'));
      setMessages(historyRes.messages);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load chat');
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void loadInitialData();
  }, [user, loadInitialData]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  function toggleDocFilter(id: string) {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((d) => d !== id) : [...prev, id],
    );
  }

  async function submitQuestion() {
    const trimmed = input.trim();
    if (!trimmed || sending) return;

    setError('');
    setSending(true);

    const optimisticUserMsg: ChatMessage = {
      id: `temp-${Date.now()}`,
      role: 'user',
      content: trimmed,
      sources: [],
      notFound: false,
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setInput('');

    try {
      const body: { question: string; documentIds?: string[] } = {
        question: trimmed,
      };
      if (selectedDocIds.length > 0) {
        body.documentIds = selectedDocIds;
      }

      const res = await apiFetch<{ message: ChatMessage }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      setMessages((prev) => [...prev, res.message]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send question');
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setInput(trimmed);
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submitQuestion();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitQuestion();
    }
  }

  async function handleClearChat() {
    if (!window.confirm('Clear all chat history? This cannot be undone.')) return;
    setClearing(true);
    setError('');
    try {
      await apiFetch<{ ok: boolean }>('/api/chat/history', { method: 'DELETE' });
      setMessages([]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear chat');
    } finally {
      setClearing(false);
    }
  }

  if (authLoading || !user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-sm text-neutral-500">Loading...</p>
      </main>
    );
  }

  const filterLabel =
    selectedDocIds.length === 0
      ? 'All documents'
      : `${selectedDocIds.length} ${selectedDocIds.length === 1 ? 'document' : 'documents'} selected`;

  return (
    <div className="flex min-h-screen flex-col bg-neutral-50">
      <AppHeader email={user.email} />

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-6 py-6">
        <div className="mb-4 empty:hidden">
          <AiStatusBanner status={aiStatus} />
        </div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
              Chat with your documents
            </h1>
            <p className="text-xs text-neutral-500">
              Answers are grounded strictly in your uploaded documents with citations.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {readyDocs.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setFilterOpen((o) => !o)}
                  className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
                >
                  Filter: {filterLabel}
                </button>

                {filterOpen && (
                  <div className="absolute right-0 z-10 mt-1.5 w-64 rounded-xl border border-neutral-200 bg-white p-3 shadow-lg">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-neutral-700">
                        Search in
                      </span>
                      {selectedDocIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedDocIds([])}
                          className="text-xs text-neutral-500 underline hover:text-neutral-900"
                        >
                          Reset to all
                        </button>
                      )}
                    </div>
                    <ul className="max-h-48 space-y-1.5 overflow-y-auto">
                      {readyDocs.map((doc) => (
                        <li key={doc.id}>
                          <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-neutral-800 hover:bg-neutral-50">
                            <input
                              type="checkbox"
                              checked={selectedDocIds.includes(doc.id)}
                              onChange={() => toggleDocFilter(doc.id)}
                              className="rounded border-neutral-300"
                            />
                            <span className="truncate">{doc.filename}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {messages.length > 0 && (
              <button
                type="button"
                onClick={handleClearChat}
                disabled={clearing || sending}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
              >
                {clearing ? 'Clearing…' : 'Clear chat'}
              </button>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-2.5 text-sm text-red-600">
            {error}
          </p>
        )}

        {initialLoading ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-neutral-200 bg-white p-8 text-sm text-neutral-500">
            Loading conversation…
          </div>
        ) : readyDocs.length === 0 && messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-neutral-200 bg-white p-10 text-center">
            <p className="text-sm font-medium text-neutral-800">
              You don&apos;t have any ready documents yet.
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              Upload a PDF or text file first, then come back here to ask questions.
            </p>
            <Link
              href="/documents"
              className="mt-4 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
            >
              Go to Documents
            </Link>
          </div>
        ) : (
          <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xs">
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {messages.length === 0 ? (
                <p className="py-12 text-center text-sm text-neutral-400">
                  Ask a question about your documents below.
                </p>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    {msg.role === 'user' ? (
                      <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl bg-neutral-900 px-4 py-2.5 text-sm text-white">
                        {msg.content}
                      </div>
                    ) : (
                      <AssistantMessageCard message={msg} />
                    )}
                  </div>
                ))
              )}

              {sending && (
                <div className="flex justify-start">
                  <div className="rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-2.5 text-sm text-neutral-500">
                    Thinking…
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>

            <form
              onSubmit={handleFormSubmit}
              className="border-t border-neutral-200 bg-neutral-50/70 p-3"
            >
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={sending || readyDocs.length === 0}
                  placeholder={
                    readyDocs.length === 0
                      ? 'Upload a document first to ask questions…'
                      : 'Ask a question… (Enter to send, Shift+Enter for new line)'
                  }
                  className="flex-1 resize-none rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none disabled:bg-neutral-100"
                />
                <button
                  type="submit"
                  disabled={sending || !input.trim() || readyDocs.length === 0}
                  className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sending ? 'Thinking…' : 'Send'}
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
