import { FileTypeBadge } from '@/components/DocumentBadges';
import type { DocumentItem } from '@/lib/types';

interface DocumentScopePickerProps {
  readyDocs: DocumentItem[];
  processingCount: number;
  selectedDocIds: string[];
  toggleDocScope: (id: string) => void;
  resetDocScope: () => void;
}

export function DocumentScopePicker({
  readyDocs, processingCount, selectedDocIds, toggleDocScope, resetDocScope,
}: DocumentScopePickerProps) {
  return (
    <div className="border-t border-[var(--border-default)] pt-4">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Active Context
        </span>
        <span className="rounded-full bg-[var(--status-ready-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-ready-text)]">
          {readyDocs.length} Ready
        </span>
      </div>

      {readyDocs.length === 0 ? (
        <p className="px-1 text-xs leading-relaxed text-[var(--text-muted)]">
          {processingCount > 0
            ? `${processingCount} ${processingCount === 1 ? 'file is' : 'files are'} still processing…`
            : 'Upload a PDF, TXT, or Markdown file to start querying.'}
        </p>
      ) : (
        <>
          <ul className="space-y-1">
            {readyDocs.map((doc) => {
              const checked =
                selectedDocIds.length === 0 || selectedDocIds.includes(doc.id);
              return (
                <li key={doc.id}>
                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-hover)]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p
                          className="truncate text-[12.5px] font-medium text-[var(--text-primary)]"
                          title={doc.filename}
                        >
                          {doc.filename}
                        </p>
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <FileTypeBadge filename={doc.filename} />
                          {doc.pages != null && (
                            <span>
                              {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDocScope(doc.id)}
                      aria-label={`Include ${doc.filename} in search`}
                      className="h-4 w-4 shrink-0 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                    />
                  </label>
                </li>
              );
            })}
          </ul>

          {selectedDocIds.length > 0 && (
            <button
              type="button"
              onClick={resetDocScope}
              className="mt-2 px-2 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              Reset to all documents
            </button>
          )}
        </>
      )}
    </div>
  );
}
