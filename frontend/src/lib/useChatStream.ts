import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useToast } from '@/components/ToastProvider';
import { ApiError, apiFetch, apiStream } from '@/lib/api';
import type { ChatMessage } from '@/lib/types';
import { useChatDraft } from '@/lib/useChatDraft';

export type ChatRequest = { question: string; documentIds?: string[] };

interface ChatStreamOptions {
  workspaceReady: boolean;
  selectedDocIds: string[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  onAnswer: (message: ChatMessage) => void;
  onBadSelection: () => void;
  onClear: () => void;
}

export function useChatStream({
  workspaceReady, selectedDocIds, setMessages, onAnswer, onBadSelection, onClear,
}: ChatStreamOptions) {
  const { toast } = useToast();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const { hasDraft, typing, typeAppend, typeReset, typeFinished } = useChatDraft();
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const [failedRequest, setFailedRequest] = useState<ChatRequest | null>(null);
  // Answers that replace a streamed draft already on screen: shown without the fade-in.
  const streamedIds = useRef(new Set<string>());
  /** Suggestions that arrived before their answer was added to the list. */
  const lateFollowUps = useRef(new Map<string, string[]>());
  const controller = useRef<AbortController | null>(null);

  async function submitQuestion(overrideText?: string, retry?: ChatRequest) {
    const question = (retry?.question ?? overrideText ?? input).trim();
    if (!question || sending || !workspaceReady) return;
    const request = retry ?? { question, documentIds: selectedDocIds.length ? [...selectedDocIds] : undefined };

    setError('');
    setFailedRequest(null);
    setSending(true);
    const abort = new AbortController();
    controller.current = abort;

    const optimisticUserMsg: ChatMessage = {
      id: `temp-${Date.now()}`,
      role: 'user',
      content: question,
      sources: [],
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    if (!overrideText) setInput((draft) => !retry || draft.trim() === question ? '' : draft);

    try {
      const res = await apiStream<{ message: ChatMessage }>('/api/chat/stream', request, abort.signal, (event, data) => {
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
      onAnswer(res.message);
    } catch (err: unknown) {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setInput((draft) => draft || question);
      // Stopped by the user: the server discards the unfinished answer, so put the question back quietly.
      if (abort.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to send question');
      if (err instanceof ApiError && err.code === 'bad_selection') {
        onBadSelection();
      } else {
        setFailedRequest(request);
      }
    } finally {
      if (controller.current === abort) controller.current = null;
      setSending(false);
      setLiveStatus(null);
      typeReset();
    }
  }

  async function confirmClearChat() {
    setClearing(true);
    setError('');
    setFailedRequest(null);
    try {
      await apiFetch<{ ok: boolean }>('/api/chat/history', { method: 'DELETE' });
      setMessages([]);
      onClear();
      toast('Conversation cleared', 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear chat');
    } finally {
      setClearing(false);
    }
  }

  function stopAnswer() {
    controller.current?.abort();
  }

  function dismissError() {
    setError('');
    setFailedRequest(null);
  }

  return {
    input, setInput, sending, liveStatus, hasDraft, typing, streamedIds, error, failedRequest,
    submitQuestion, stopAnswer, clearing, confirmClearChat, dismissError,
  };
}
