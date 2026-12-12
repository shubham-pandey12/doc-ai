import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import { ArrowUp, FileText, Square } from 'lucide-react';

interface ChatComposerProps {
  input: string;
  setInput: (value: string) => void;
  sending: boolean;
  workspaceReady: boolean;
  hasReadyDocs: boolean;
  activeScopeCount: number;
  openDocumentScope: () => void;
  submitQuestion: () => Promise<void>;
  stopAnswer: () => void;
}

export function ChatComposer({
  input, setInput, sending, workspaceReady, hasReadyDocs, activeScopeCount, openDocumentScope, submitQuestion, stopAnswer,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // Give focus back to the input once an answer is done.
  const wasSending = useRef(false);
  useEffect(() => {
    if (wasSending.current && !sending) textareaRef.current?.focus();
    wasSending.current = sending;
  }, [sending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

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

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 sm:px-6 sm:py-4">
      <form
        onSubmit={handleFormSubmit}
        className="mx-auto w-full max-w-3xl rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 shadow-sm transition-all focus-within:border-[var(--accent)] focus-within:shadow-md focus-within:ring-1 focus-within:ring-[var(--accent-border)]"
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            id="chat-question"
            name="question"
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about your documents…"
            aria-label="Ask about your documents"
            className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex shrink-0 items-center gap-1.5 pb-0.5">
            {hasReadyDocs && (
              <button
                type="button"
                onClick={openDocumentScope}
                title="Change document scope"
                className="hidden items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:inline-flex"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                {activeScopeCount} {activeScopeCount === 1 ? 'doc' : 'docs'}
              </button>
            )}

            {sending ? (
              <motion.button
                type="button"
                whileTap={{ scale: 0.93 }}
                onClick={stopAnswer}
                aria-label="Stop answer"
                title="Stop answer"
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </motion.button>
            ) : (
              <motion.button
                type="submit"
                whileTap={{ scale: 0.93 }}
                disabled={!workspaceReady || !input.trim()}
                aria-label="Send question"
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ArrowUp className="h-4 w-4" />
              </motion.button>
            )}
          </div>
        </div>
      </form>
      <p className="mx-auto mt-1.5 hidden max-w-3xl text-center text-[11px] text-[var(--text-muted)] sm:block">
        Enter to send · Shift+Enter for new line · Ctrl K to jump between documents
      </p>
    </div>
  );
}
