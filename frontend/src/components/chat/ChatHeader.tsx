import { BookOpen, PanelRightClose, PanelRightOpen, Trash2 } from 'lucide-react';

interface ChatHeaderProps {
  scopePillLabel: string;
  hasReadyDocs: boolean;
  hasMessages: boolean;
  clearing: boolean;
  sending: boolean;
  inspectorOpen: boolean;
  sourceCount: number;
  openDocumentScope: () => void;
  openMobileDocumentScope: () => void;
  openClearModal: () => void;
  toggleSources: () => void;
}

export function ChatHeader({
  scopePillLabel, hasReadyDocs, hasMessages, clearing, sending, inspectorOpen, sourceCount,
  openDocumentScope, openMobileDocumentScope, openClearModal, toggleSources,
}: ChatHeaderProps) {
  return (
    <>
      <header className="hidden h-14 shrink-0 items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-canvas)] px-6 lg:flex">
        <div className="flex items-center gap-3">
          <h1 className="font-serif text-xl font-medium tracking-tight text-[var(--text-primary)]">
            Grounded Q&amp;A
          </h1>
          <button
            type="button"
              onClick={openDocumentScope}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                hasReadyDocs ? 'bg-emerald-600' : 'bg-amber-500'
              }`}
            />
            {scopePillLabel}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {hasMessages && (
            <button
              type="button"
              onClick={openClearModal}
              disabled={clearing || sending}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear chat
            </button>
          )}
          <button
            type="button"
              onClick={toggleSources}
            aria-expanded={inspectorOpen}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] active:scale-[0.98]"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
            )}
            <span>Sources</span>
            {sourceCount > 0 && (
              <span className="rounded bg-[var(--accent-soft)] px-1.5 text-[11px] font-semibold text-[var(--accent)]">
                {sourceCount}
              </span>
            )}
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2 lg:hidden">
        <button
          type="button"
            onClick={openMobileDocumentScope}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)]"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              hasReadyDocs ? 'bg-emerald-600' : 'bg-amber-500'
            }`}
          />
          {scopePillLabel}
        </button>
        {hasMessages && (
          <button
            type="button"
            onClick={openClearModal}
            disabled={clearing || sending}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-red-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        )}
      </div>
    </>
  );
}

export function MobileSourcesButton({ sourceCount, open }: { sourceCount: number; open: () => void }) {
  return (
    <button
      type="button"
      onClick={open}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
    >
      <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
      <span>Sources</span>
      {sourceCount > 0 && (
        <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[11px] font-semibold text-[var(--accent)]">
          {sourceCount}
        </span>
      )}
    </button>
  );
}
