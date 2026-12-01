import { useState } from 'react';
import { Info } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface InfoTooltipProps {
  label: string;
  content: string;
  className?: string;
}

/** Accessible hover/keyboard-focus tooltip for GovTech KPIs and AI thresholds. */
export function InfoTooltip({ label, content, className }: InfoTooltipProps) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className={cn('relative inline-flex items-center', className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-slate-400 hover:text-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      {open ? (
        <span
          role="tooltip"
          className="absolute bottom-full left-1/2 z-40 mb-1.5 w-56 -translate-x-1/2 rounded-lg border border-slate-200 bg-navy-900 px-2.5 py-1.5 text-[11px] font-normal leading-snug text-white shadow-md"
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
