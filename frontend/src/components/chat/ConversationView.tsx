import { useCallback, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import { AiStatusBanner } from '@/components/AiStatusBanner';
import { ChatEmptyState, SuggestedQuestions } from '@/components/chat/ChatEmptyState';
import { DraftAnswer, RetrievalThinkingCard } from '@/components/chat/ChatDraftCards';
import { MessageCard } from '@/components/chat/MessageCard';
import type { useChatStream } from '@/lib/useChatStream';
import type { useChatWorkspace } from '@/lib/useChatWorkspace';

interface ConversationViewProps {
  needsApiKey: boolean;
  onOpenSettings: () => void;
  workspace: Pick<ReturnType<typeof useChatWorkspace>,
    'messages' | 'initialLoading' | 'workspaceError' | 'retryWorkspace' | 'activeMessage' |
    'activeCitation' | 'handleInspectCitation' | 'handleOpenSources'>;
  stream: Pick<ReturnType<typeof useChatStream>,
    'error' | 'failedRequest' | 'submitQuestion' | 'dismissError' | 'sending' |
    'streamedIds' | 'liveStatus' | 'hasDraft' | 'typing'>;
  readyCount: number;
  processingCount: number;
  activeScopeCount: number;
}

export function ConversationView({ needsApiKey, onOpenSettings, workspace, stream, readyCount, processingCount, activeScopeCount }: ConversationViewProps) {
  const {
    messages, initialLoading, workspaceError, retryWorkspace, activeMessage, activeCitation,
    handleInspectCitation, handleOpenSources,
  } = workspace;
  const { error, failedRequest, submitQuestion, dismissError, sending, streamedIds, liveStatus, hasDraft, typing } = stream;

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // True while the user is at (or near) the bottom of the conversation; scrolling up turns following off.
  const followRef = useRef(true);
  const followBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, []);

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

  return (
    <div ref={scrollRef} className="vl-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        <AiStatusBanner needsKey={needsApiKey} onOpenSettings={onOpenSettings} />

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
                        onClick={dismissError}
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
         ) : workspaceError ? null : readyCount === 0 && messages.length === 0 ? (
           <ChatEmptyState processingCount={processingCount} />
         ) : messages.length === 0 ? (
           <SuggestedQuestions activeScopeCount={activeScopeCount} sending={sending} submitQuestion={submitQuestion} />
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
  );
}
