import Link from 'next/link';
import { FileSearch } from 'lucide-react';

interface BrandMarkProps {
  href?: string;
  subtitle?: string;
  compact?: boolean;
}

export function BrandMark({ href, subtitle, compact = false }: BrandMarkProps) {
  const inner = (
    <span className="inline-flex items-center gap-2.5">
      <span
        className={`flex shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white shadow-xs ${
          compact ? 'h-7 w-7' : 'h-8 w-8'
        }`}
        aria-hidden="true"
      >
        <FileSearch className={compact ? 'h-4 w-4' : 'h-[18px] w-[18px]'} strokeWidth={2} />
      </span>
      <span className="flex flex-col leading-tight">
        <span
          className={`font-semibold tracking-tight text-[var(--text-primary)] ${
            compact ? 'text-sm' : 'text-[15px]'
          }`}
        >
          ViralLens Docs
        </span>
        {subtitle && (
          <span className="text-[11px] font-normal text-[var(--text-muted)]">{subtitle}</span>
        )}
      </span>
    </span>
  );

  if (href) {
    return (
      <Link href={href} className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-lg">
        {inner}
      </Link>
    );
  }
  return inner;
}
