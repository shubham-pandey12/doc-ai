export type DocumentStatus = 'processing' | 'ready' | 'failed';

export function StatusBadge({ status }: { status: DocumentStatus }) {
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-processing-border)] bg-[var(--status-processing-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--status-processing-text)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        Processing…
      </span>
    );
  }
  if (status === 'ready') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-ready-border)] bg-[var(--status-ready-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--status-ready-text)]">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
        Ready
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--status-failed-text)]">
      <span className="h-1.5 w-1.5 rounded-full bg-red-600" />
      Failed
    </span>
  );
}

export function FileTypeBadge({ filename }: { filename: string }) {
  const lower = filename.toLowerCase();
  const ext = lower.endsWith('.pdf')
    ? 'PDF'
    : lower.endsWith('.md')
      ? 'MD'
      : lower.endsWith('.txt')
        ? 'TXT'
        : 'FILE';

  return (
    <span className="inline-flex shrink-0 items-center rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wide text-[var(--text-secondary)]">
      {ext}
    </span>
  );
}

export function formatDocDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
