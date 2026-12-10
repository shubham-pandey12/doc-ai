'use client';

import { Children, cloneElement, isValidElement, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownAnswerProps {
  content: string;
  validNumbers: Set<number>;
  activeCitation: number | null;
  onSelectCitation: (n: number) => void;
}

function injectCitations(
  node: ReactNode,
  validNumbers: Set<number>,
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
          if (validNumbers.has(n)) {
            const isActive = activeCitation === n;
            return (
              <button
                key={`${idx}-${pIdx}`}
                type="button"
                onClick={() => onSelectCitation(n)}
                title={`Inspect source [${n}]`}
                className={`mx-0.5 inline-flex items-center rounded-md border px-1.5 py-0.5 align-baseline font-sans text-[11px] font-semibold leading-none transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  isActive
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                    : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-white'
                }`}
              >
                [{n}]
              </button>
            );
          }
        }
        return part;
      });
    }

    if (isValidElement<{ children?: ReactNode }>(child) && child.props?.children) {
      // Do not parse citations inside code blocks
      if (child.type === 'code' || child.type === 'pre') return child;
      return cloneElement(child, {
        ...child.props,
        children: injectCitations(
          child.props.children,
          validNumbers,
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
  validNumbers,
  activeCitation,
  onSelectCitation,
}: MarkdownAnswerProps) {
  const wrap = (children: ReactNode) =>
    injectCitations(children, validNumbers, activeCitation, onSelectCitation);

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
