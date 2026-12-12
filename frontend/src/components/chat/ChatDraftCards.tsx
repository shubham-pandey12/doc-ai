import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { MessageCard } from '@/components/chat/MessageCard';
import type { ChatMessage } from '@/lib/types';
import type { TypingState } from '@/lib/useChatDraft';

const THINKING_LINES = [
  'Reading your documents…',
  'Finding the right pages…',
  'Double-checking the facts…',
  'Almost there…',
];

export function RetrievalThinkingCard({ label }: { label?: string | null }) {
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
const noop = () => {};
const CITATION_MARKS = /\s*\[\d+(?:\s*[,;]\s*\d+)*\]?$|\s*\[\d+(?:\s*[,;]\s*\d+)*\]/g;

/** The answer being typed. Owns its text so each typed step re-renders this card, not the whole page. */
export function DraftAnswer({ typing, onGrow }: { typing: { current: TypingState }; onGrow: () => void }) {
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
