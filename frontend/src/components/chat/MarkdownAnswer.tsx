'use client';

import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { CitationSource } from '@/lib/types';

interface MarkdownAnswerProps {
  content: string;
  sourceMap: Map<number, CitationSource>;
  activeCitation: number | null;
  onSelectCitation: (n: number) => void;
}

/** The first few sentences of a passage: the hover preview is a peek, the side panel has the full text. */
function previewExcerpt(text: string, maxSentences = 4, maxChars = 320): string {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+(?:[.!?]+|$)/g) ?? [text];
  let out = sentences.slice(0, maxSentences).join('').trim();
  if (out.length > maxChars) out = `${out.slice(0, maxChars).replace(/\s+\S*$/, '')}…`;
  else if (sentences.length > maxSentences) out += ' …';
  return out;
}

function CitationChip({
  n,
  source,
  isActive,
  onSelect,
}: {
  n: number;
  source: CitationSource;
  isActive: boolean;
  onSelect: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  // Fixed position computed from the chip, rendered in a portal on <body>: the answer card and the
  // scrolling message list would otherwise clip the preview.
  const popupRef = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!hovered) return;
    const hide = () => setHovered(false);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hovered]);

  // Once the preview is rendered (hidden), measure it and place it where it fits: above the chip if
  // there is room, else below, else on whichever side has more space, always kept inside the window.
  useLayoutEffect(() => {
    if (!hovered) {
      setPos(null);
      return;
    }
    const r = anchorRef.current?.getBoundingClientRect();
    const popup = popupRef.current;
    if (!r || !popup) return;
    const gap = 8;
    const { offsetWidth: w, offsetHeight: h } = popup;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(r.left + r.width / 2 - w / 2, gap), vw - w - gap);
    const spaceAbove = r.top - gap;
    const spaceBelow = vh - r.bottom - gap;
    let top: number;
    if (spaceAbove >= h) top = r.top - gap - h;
    else if (spaceBelow >= h) top = r.bottom + gap;
    else top = spaceAbove > spaceBelow ? gap : vh - h - gap;
    setPos({ left, top: Math.max(gap, top) });
  }, [hovered]);

  function show() {
    setHovered(true);
  }

  const pageLabel =
    source.page != null
      ? source.pageEnd != null && source.pageEnd !== source.page
        ? `pp. ${source.page}–${source.pageEnd}`
        : `p. ${source.page}`
      : null;

  return (
    <span
      ref={anchorRef}
      className="relative mx-0.5 inline-block align-baseline"
      onMouseEnter={show}
      onMouseLeave={() => setHovered(false)}
    >
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={onSelect}
        onFocus={show}
        onBlur={() => setHovered(false)}
        aria-label={`Inspect citation ${n}: ${source.filename}`}
        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-sans text-[11px] font-semibold leading-none transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          isActive
            ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-2xs'
            : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-white'
        }`}
      >
        [{n}]
      </motion.button>

      {/* Floating Citation Hover Peek Popover */}
      {typeof document !== 'undefined' && createPortal(
      <AnimatePresence>
        {hovered && (
          <motion.span
            ref={popupRef}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: pos ? 1 : 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            role="tooltip"
            style={{ position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
            className="pointer-events-none z-[100] hidden w-72 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-left font-sans shadow-xl sm:block"
          >
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {source.filename}
              </span>
              {pageLabel && (
                <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                  {pageLabel}
                </span>
              )}
            </span>
            {source.section && (
              <span className="mt-0.5 block truncate text-[11px] text-[var(--text-muted)]">
                {source.section}
              </span>
            )}
            <span className="mt-2 line-clamp-5 border-l-2 border-l-[var(--accent)] pl-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              {source.deleted || !source.excerpt
                ? source.outdated
                  ? 'Replaced by a newer version of the document — excerpt removed.'
                  : 'Source document was deleted — excerpt unavailable.'
                : previewExcerpt(source.excerpt)}
            </span>
            <span className="mt-1.5 block text-[10px] font-medium text-[var(--accent)]">
              Click to open in Source Inspector →
            </span>
          </motion.span>
        )}
      </AnimatePresence>,
      document.body,
      )}
    </span>
  );
}

function injectCitations(
  node: ReactNode,
  sourceMap: Map<number, CitationSource>,
  activeCitation: number | null,
  onSelectCitation: (n: number) => void,
): ReactNode {
  return Children.map(node, (child, idx) => {
    if (typeof child === 'string') {
      const parts = child.split(/(\[\d+\])/g);
      if (parts.length === 1) return child;
      return parts.map((part, pIdx) => {
        const match = /^\[(\d+)\]$/.exec(part);
        if (match) {
          const n = Number(match[1]);
          const source = sourceMap.get(n);
          if (source) {
            return (
              <CitationChip
                key={`${idx}-${pIdx}`}
                n={n}
                source={source}
                isActive={activeCitation === n}
                onSelect={() => onSelectCitation(n)}
              />
            );
          }
        }
        return part;
      });
    }

    if (isValidElement<{ children?: ReactNode }>(child) && child.props?.children) {
      if (child.type === 'code' || child.type === 'pre') return child;
      return cloneElement(child, {
        ...child.props,
        children: injectCitations(
          child.props.children,
          sourceMap,
          activeCitation,
          onSelectCitation,
        ),
      });
    }

    return child;
  });
}

export function MarkdownAnswer({
  content,
  sourceMap,
  activeCitation,
  onSelectCitation,
}: MarkdownAnswerProps) {
  const wrap = (children: ReactNode) =>
    injectCitations(children, sourceMap, activeCitation, onSelectCitation);

  return (
    <div className="vl-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p>{wrap(children)}</p>,
          li: ({ children }) => <li>{wrap(children)}</li>,
          td: ({ children }) => <td>{wrap(children)}</td>,
          th: ({ children }) => <th>{wrap(children)}</th>,
          blockquote: ({ children }) => <blockquote>{wrap(children)}</blockquote>,
          h1: ({ children }) => <h1>{wrap(children)}</h1>,
          h2: ({ children }) => <h2>{wrap(children)}</h2>,
          h3: ({ children }) => <h3>{wrap(children)}</h3>,
          strong: ({ children }) => <strong>{wrap(children)}</strong>,
          em: ({ children }) => <em>{wrap(children)}</em>,
          // Answers repeat document text, which may be hostile: never load a remote image
          // (it would leak that the answer was viewed), and open links safely, showing their domain.
          img: ({ alt }) => <span className="text-[var(--text-muted)]">[image{alt ? `: ${alt}` : ''} not loaded]</span>,
          a: ({ href, children }) => {
            let host = '';
            try {
              const url = new URL(href ?? '', 'http://invalid.local');
              if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return <span>{children}</span>;
              host = url.host;
            } catch {
              return <span>{children}</span>;
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {children}
                {host && host !== 'invalid.local' && <span className="ml-1 text-xs text-[var(--text-muted)]">({host})</span>}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="my-3 w-full overflow-x-auto rounded-lg">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
