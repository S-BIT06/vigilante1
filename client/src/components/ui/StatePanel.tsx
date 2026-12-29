import React from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';

interface StatePanelProps {
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  empty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
  loadingLabel?: string;
  children?: React.ReactNode;
}

/**
 * Guarantees every screen exposes accessible Loading, Empty, Error, and Success states.
 */
export const StatePanel: React.FC<StatePanelProps> = ({
  loading,
  error,
  onRetry,
  empty,
  emptyTitle = 'Nothing here yet',
  emptyDescription,
  emptyAction,
  loadingLabel = 'Loading…',
  children,
}) => {
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="surface flex flex-col items-center justify-center gap-3 p-10 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
        <p className="text-soft">
          {loadingLabel}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="surface border-need/50 p-6 sm:p-8"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-need" />
            <div>
              <h2 className="font-title text-lg font-semibold text-ink">
                This page could not be loaded
              </h2>
              <p className="mt-1 text-soft">{error}</p>
            </div>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="btn btn-quiet shrink-0"
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  if (empty) {
    return (
      <div className="surface flex flex-col items-start gap-3 p-8">
        <h2 className="font-title text-[22px] font-semibold text-ink">
          {emptyTitle}
        </h2>
        {emptyDescription && (
          <p className="max-w-[70ch] text-soft">{emptyDescription}</p>
        )}
        {emptyAction && <div className="mt-2">{emptyAction}</div>}
      </div>
    );
  }

  return <>{children}</>;
};
