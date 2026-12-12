import { Loader2 } from 'lucide-react';

export function SessionGate({
  loadingLabel,
  error,
  onRetry,
}: {
  loadingLabel: string;
  error: string;
  onRetry: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-6">
      {error ? (
        <div className="flex max-w-sm flex-col items-center gap-3 text-center text-sm text-[var(--text-secondary)]">
          <p role="alert">{error}</p>
          <button type="button" onClick={onRetry} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-white">
            Retry session check
          </button>
        </div>
      ) : (
        <div role="status" className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
          {loadingLabel}
        </div>
      )}
    </main>
  );
}
