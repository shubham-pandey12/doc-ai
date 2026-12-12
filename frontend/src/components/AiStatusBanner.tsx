import { AlertTriangle, Settings } from 'lucide-react';

interface AiStatusBannerProps {
  needsKey: boolean;
  onOpenSettings?: () => void;
}

export function AiStatusBanner({ needsKey, onOpenSettings }: AiStatusBannerProps) {
  if (!needsKey) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-processing-border)] bg-[var(--status-processing-bg)] px-4 py-3 text-sm text-amber-950"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        <p className="font-medium">
          Add your Gemini key in Settings to upload documents and ask questions
        </p>
      </div>
      {onOpenSettings && (
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] active:scale-[0.98]"
        >
          <Settings className="h-3.5 w-3.5" />
          Open Settings
        </button>
      )}
    </div>
  );
}
