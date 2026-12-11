'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { BookOpen, Check, Copy, FileText, Trash2, Upload, X } from 'lucide-react';
import { FileTypeBadge, StatusBadge } from '@/components/DocumentBadges';
import { useToast } from '@/components/ToastProvider';
import type { CitationSource, DocumentItem } from '@/lib/types';

interface SourceInspectorPanelProps {
  sources: CitationSource[];
  activeCitation: number | null;
  onSelectCitation: (n: number) => void;
  documents: DocumentItem[];
  selectedDocIds: string[];
  onToggleDoc: (id: string) => void;
  onResetDocs: () => void;
  activeTab: 'citations' | 'documents';
  onTabChange: (tab: 'citations' | 'documents') => void;
  onClose?: () => void;
  isDrawer?: boolean;
}

function formatPageRange(page: number | null, pageEnd?: number | null): string | null {
  if (page == null) return null;
  if (pageEnd != null && pageEnd !== page) return `Pages ${page}–${pageEnd}`;
  return `Page ${page}`;
}

export function SourceInspectorPanel({
  sources,
  activeCitation,
  onSelectCitation,
  documents,
  selectedDocIds,
  onToggleDoc,
  onResetDocs,
  activeTab,
  onTabChange,
  onClose,
  isDrawer = false,
}: SourceInspectorPanelProps) {
  const { toast } = useToast();
  const [copiedNum, setCopiedNum] = useState<number | null>(null);
  const cardRefs = useRef<Map<number, HTMLLIElement>>(new Map());

  useEffect(() => {
    if (activeTab !== 'citations' || activeCitation == null) return;
    const el = cardRefs.current.get(activeCitation);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeCitation, activeTab]);

  async function handleCopyExcerpt(src: CitationSource) {
    if (!src.excerpt) return;
    try {
      await navigator.clipboard.writeText(src.excerpt);
      setCopiedNum(src.n);
      toast(`Excerpt [${src.n}] copied`, 'success');
      setTimeout(() => setCopiedNum(null), 1800);
    } catch {
      toast('Could not copy excerpt to clipboard', 'error');
    }
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-surface)]">
      {/* Header with Spring Segmented Tabs */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] px-4">
        <div
          role="tablist"
          aria-label="Inspector tabs"
          className="relative flex flex-1 items-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-0.5"
        >
          {(['citations', 'documents'] as const).map((tab) => {
            const active = activeTab === tab;
            const label =
              tab === 'citations'
                ? `Citations (${sources.length})`
                : `Documents (${documents.length})`;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab)}
                className={`relative flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId={isDrawer ? 'drawer-inspector-tab' : 'desktop-inspector-tab'}
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 rounded-md bg-[var(--bg-surface)] shadow-2xs"
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            );
          })}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={isDrawer ? 'Close source inspector' : 'Collapse source inspector'}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Body */}
      <div className="vl-scroll flex-1 overflow-y-auto p-4">
        {activeTab === 'citations' ? (
          sources.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-5 py-10 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                <BookOpen className="h-5 w-5" />
              </span>
              <p className="mt-3 text-sm font-medium text-[var(--text-primary)]">
                Source verification panel
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Hover or click any inline citation like{' '}
                <span className="font-semibold text-[var(--accent)]">[1]</span> in an answer to
                inspect the exact supporting passage, section heading, and page reference here.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {sources.map((src, idx) => {
                const isSelected = activeCitation === src.n;
                const pageLabel = formatPageRange(src.page, src.pageEnd);
                return (
                  <motion.li
                    key={`${src.n}-${src.documentId}`}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, delay: idx * 0.04 }}
                    ref={(el) => {
                      if (el) cardRefs.current.set(src.n, el);
                      else cardRefs.current.delete(src.n);
                    }}
                    onClick={() => onSelectCitation(src.n)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition-all ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--bg-surface)] ring-2 ring-[var(--accent-border)] shadow-xs'
                        : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-semibold transition-colors ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                              : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          }`}
                        >
                          [{src.n}]
                        </span>
                        <span
                          className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]"
                          title={src.filename}
                        >
                          {src.filename}
                        </span>
                      </div>
                      {pageLabel && (
                        <span className="shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          {pageLabel}
                        </span>
                      )}
                    </div>

                    {src.section && (
                      <p className="mt-1.5 text-xs text-[var(--text-muted)]">{src.section}</p>
                    )}

                    {src.deleted || src.excerpt === null ? (
                      <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>{src.outdated ? 'Replaced by a newer version of the document — excerpt removed.' : 'Source document was deleted — excerpt unavailable.'}</span>
                      </div>
                    ) : (
                      <div className="mt-3 rounded-r-lg border-l-[3px] border-l-[var(--accent)] bg-[var(--bg-subtle)] px-3 py-2.5">
                        <pre className="whitespace-pre-wrap break-words font-sans text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                          &ldquo;{src.excerpt}&rdquo;
                        </pre>
                        <div className="mt-2 flex justify-end">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopyExcerpt(src);
                            }}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            {copiedNum === src.n ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                Copy passage
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </motion.li>
                );
              })}
            </ul>
          )
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-[var(--text-secondary)]">
                {selectedDocIds.length === 0
                  ? 'Searching all ready documents'
                  : `Scoped to ${selectedDocIds.length} selected`}
              </p>
              {selectedDocIds.length > 0 && (
                <button
                  type="button"
                  onClick={onResetDocs}
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  Reset to all
                </button>
              )}
            </div>

            {documents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] p-6 text-center">
                <FileText className="mx-auto h-6 w-6 text-[var(--text-muted)]" />
                <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                  No documents yet
                </p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Upload PDF, TXT, or Markdown files to ground your answers.
                </p>
                <Link
                  href="/documents"
                  className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Go to Documents
                </Link>
              </div>
            ) : (
              <ul className="space-y-2">
                {documents.map((doc) => {
                  const isReady = doc.status === 'ready';
                  const checked =
                    isReady &&
                    (selectedDocIds.length === 0 || selectedDocIds.includes(doc.id));
                  return (
                    <li
                      key={doc.id}
                      className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 transition-colors hover:border-[var(--border-strong)]"
                    >
                      <label
                        className={`flex items-start gap-2.5 ${
                          isReady ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={!isReady}
                          checked={checked}
                          onChange={() => onToggleDoc(doc.id)}
                          className="mt-0.5 h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="truncate text-[13px] font-medium text-[var(--text-primary)]"
                              title={doc.filename}
                            >
                              {doc.filename}
                            </span>
                            <FileTypeBadge filename={doc.filename} />
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2">
                            <StatusBadge status={doc.status} />
                            {doc.pages != null && (
                              <span className="text-[11px] text-[var(--text-muted)]">
                                {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}

            <Link
              href="/documents"
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)]"
            >
              Manage Document Library
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
