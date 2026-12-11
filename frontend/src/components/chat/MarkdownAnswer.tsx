'use client';

import {
  Children,
  cloneElement,
  isValidElement,
  useState,
  type ReactNode,
} from 'react';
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

  const pageLabel =
    source.page != null
      ? source.pageEnd != null && source.pageEnd !== source.page
        ? `pp. ${source.page}–${source.pageEnd}`
        : `p. ${source.page}`
      : null;

  return (
    <span
      className="relative mx-0.5 inline-block align-baseline"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={onSelect}
        onFocus={() => setHovered(true)}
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
      <AnimatePresence>
        {hovered && (
          <motion.span
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.96 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            role="tooltip"
            className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden w-72 -translate-x-1/2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-left font-sans shadow-xl sm:block"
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
            <span className="mt-2 block line-clamp-3 border-l-2 border-l-[var(--accent)] pl-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              {source.deleted || !source.excerpt
                ? source.outdated
                  ? 'Replaced by a newer version of the document — excerpt removed.'
                  : 'Source document was deleted — excerpt unavailable.'
                : source.excerpt}
            </span>
            <span className="mt-1.5 block text-[10px] font-medium text-[var(--accent)]">
              Click to open in Source Inspector →
            </span>
          </motion.span>
        )}
      </AnimatePresence>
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
