import type { AiStatus } from '@/lib/useAiStatus';

export function AiStatusBanner({ status }: { status: AiStatus | null }) {
  if (!status || status.missingKeys.length === 0) return null;

  return (
    <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="font-medium">AI services are not configured</p>
      <p className="mt-1 text-amber-800">
        The server is missing{' '}
        {status.missingKeys.map((key, i) => (
          <span key={key}>
            {i > 0 && ' and '}
            <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-xs">{key}</code>
          </span>
        ))}
        . Add {status.missingKeys.length > 1 ? 'them' : 'it'} to <code className="font-mono text-xs">.env</code>{' '}
        and restart the backend. Until then, uploads and chat are disabled.
      </p>
    </div>
  );
}
