import { AlertTriangle } from 'lucide-react';
import type { AiStatus } from '@/lib/useAiStatus';

export function AiStatusBanner({ status }: { status: AiStatus | null }) {
  if (!status || status.missingKeys.length === 0) return null;

  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-xl border border-[var(--status-processing-border)] bg-[var(--status-processing-bg)] px-4 py-3 text-sm text-amber-950"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <div>
        <p className="font-medium">AI services are not configured</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-amber-900/90">
          The server is missing{' '}
          {status.missingKeys.map((key, i) => (
            <span key={key}>
              {i > 0 && ' and '}
              <code className="rounded bg-amber-100/80 px-1.5 py-0.5 font-mono text-xs">
                {key}
              </code>
            </span>
          ))}
          . Add {status.missingKeys.length > 1 ? 'them' : 'it'} to{' '}
          <code className="font-mono text-xs">.env</code> and restart the backend. Until then,
          uploads and chat are disabled.
        </p>
      </div>
    </div>
  );
}
