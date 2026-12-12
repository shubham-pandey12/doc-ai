import { useRef, useState } from 'react';

export interface TypingState {
  target: string;
  shown: number;
  frame: number;
  lastPaint: number;
  waiters: (() => void)[];
  listener: ((text: string) => void) | null;
}

export function useChatDraft() {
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

  return { hasDraft, typing, typeAppend, typeReset, typeFinished };
}
