import { Loader2 } from 'lucide-react';
import { SkeletonCards, SkeletonList } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export interface LoadingStateProps {
  message?: string;
  variant?: 'cards' | 'table' | 'dashboard' | 'spinner';
  className?: string;
}

export function LoadingState({
  message = 'Loading...',
  variant = 'cards',
  className,
}: LoadingStateProps) {
  return (
    <div
      className={cn('space-y-4 py-4', className)}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-center gap-2 text-sm font-medium text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
        <span>{message}</span>
      </div>

      {variant === 'dashboard' ? (
        <div className="space-y-4">
          <SkeletonCards count={4} />
          <SkeletonList rows={3} />
        </div>
      ) : variant === 'table' || variant === 'cards' ? (
        <SkeletonList rows={3} />
      ) : null}
    </div>
  );
}
