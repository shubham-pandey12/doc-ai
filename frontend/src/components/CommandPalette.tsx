'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  FileText,
  MessageSquareText,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { FileTypeBadge } from '@/components/DocumentBadges';
import { apiFetch } from '@/lib/api';
import type { DocumentItem } from '@/lib/types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  documents?: DocumentItem[];
  onUploadClick?: () => void;
}

interface CommandAction {
  id: string;
  group: 'Navigation' | 'Documents';
  label: string;
  subtitle?: string;
  badge?: string;
  icon: 'chat' | 'docs' | 'upload' | 'file';
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  documents: propDocs,
  onUploadClick,
}: CommandPaletteProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [fetchedDocs, setFetchedDocs] = useState<DocumentItem[]>([]);

  const docs = propDocs ?? fetchedDocs;

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 25);
    if (!propDocs) {
      apiFetch<{ documents: DocumentItem[] }>('/api/documents')
        .then((res) => setFetchedDocs(res.documents))
        .catch(() => {});
    }
    return () => clearTimeout(timer);
  }, [open, propDocs]);

  const actions = useMemo<CommandAction[]>(() => {
    const base: CommandAction[] = [
      {
        id: 'nav-chat',
        group: 'Navigation',
        label: 'Open Grounded Q&A Workspace',
        subtitle: 'Ask questions and inspect inline citations',
        icon: 'chat',
        run: () => {
          onClose();
          router.push('/chat');
        },
      },
      {
        id: 'nav-docs',
        group: 'Navigation',
        label: 'Open Document Library',
        subtitle: 'Manage, replace, or delete uploaded files',
        icon: 'docs',
        run: () => {
          onClose();
          router.push('/documents');
        },
      },
      {
        id: 'act-upload',
        group: 'Navigation',
        label: 'Upload a new document',
        subtitle: 'PDF, TXT, or Markdown up to 25 MB',
        icon: 'upload',
        run: () => {
          onClose();
          if (onUploadClick) onUploadClick();
          else router.push('/documents');
        },
      },
    ];

    const readyDocs = docs.filter((d) => d.status === 'ready');
    const docActions: CommandAction[] = readyDocs.map((doc) => ({
      id: `doc-${doc.id}`,
      group: 'Documents',
      label: doc.filename,
      subtitle: doc.pages != null ? `Scope chat to this file · ${doc.pages}p` : 'Scope chat to this file',
      badge: doc.filename,
      icon: 'file',
      run: () => {
        onClose();
        router.push(`/chat?doc=${encodeURIComponent(doc.id)}`);
      },
    }));

    const all = [...base, ...docActions];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.subtitle ?? '').toLowerCase().includes(q),
    );
  }, [docs, query, onClose, onUploadClick, router]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, actions.length]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (actions.length === 0 ? 0 : (i + 1) % actions.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          actions.length === 0 ? 0 : (i - 1 + actions.length) % actions.length,
        );
      } else if (e.key === 'Enter' && actions[activeIndex]) {
        e.preventDefault();
        actions[activeIndex].run();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, actions, activeIndex, onClose]);

  const renderIcon = (kind: CommandAction['icon']) => {
    if (kind === 'chat') return <MessageSquareText className="h-4 w-4 text-[var(--accent)]" />;
    if (kind === 'upload') return <Upload className="h-4 w-4 text-[var(--accent)]" />;
    return <FileText className="h-4 w-4 text-[var(--text-muted)]" />;
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cmdk-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-50 flex items-start justify-center bg-[#1c1917]/40 px-4 pt-[12vh] backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Quick command palette"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            key="cmdk-panel"
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -6 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl"
          >
            {/* Search Input */}
            <div className="flex items-center gap-2.5 border-b border-[var(--border-default)] px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Jump to a document or action…"
                className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close command palette"
                className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Results */}
            <div className="vl-scroll max-h-80 overflow-y-auto p-2">
              {actions.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-[var(--text-muted)]">
                  No matching documents or actions.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {actions.map((item, idx) => {
                    const active = idx === activeIndex;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={item.run}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]">
                              {renderIcon(item.icon)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                                  {item.label}
                                </span>
                                {item.badge && <FileTypeBadge filename={item.badge} />}
                              </div>
                              {item.subtitle && (
                                <p className="truncate text-xs text-[var(--text-muted)]">
                                  {item.subtitle}
                                </p>
                              )}
                            </div>
                          </div>
                          <ArrowRight
                            className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                              active
                                ? 'translate-x-0.5 text-[var(--accent)]'
                                : 'text-[var(--text-muted)] opacity-0'
                            }`}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Footer Hints */}
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-2 text-[11px] text-[var(--text-muted)]">
              <div className="flex items-center gap-3">
                <span>
                  <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[10px]">
                    ↑↓
                  </kbd>{' '}
                  Navigate
                </span>
                <span>
                  <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[10px]">
                    Enter
                  </kbd>{' '}
                  Open
                </span>
              </div>
              <span>
                <kbd className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[10px]">
                  Esc
                </kbd>{' '}
                Close
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
