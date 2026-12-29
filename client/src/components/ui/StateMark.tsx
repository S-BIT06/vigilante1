import React from 'react';
import type { FileState } from '../dashboard/night';

/** The state of a file: always a shape with words, never a colour alone. */
export const StateMark: React.FC<{ state: FileState; label: string }> = ({ state, label }) => (
  <span
    className={`inline-flex items-center gap-2.5 whitespace-nowrap ${
      state === 'needs' ? 'text-need' : state === 'waiting' || state === 'skipped' ? 'text-soft' : 'text-ink'
    }`}
  >
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className="shrink-0">
      {state === 'draft' && <path d="M7 1L13 7L7 13L1 7Z" fill="var(--fill)" />}
      {state === 'needs' && <path d="M7 1L13.5 12.5H.5Z" fill="var(--need)" />}
      {state === 'waiting' && <circle cx="7" cy="7" r="5" stroke="var(--soft)" strokeWidth="1.5" />}
      {state === 'skipped' && <path d="M2 7h10" stroke="var(--soft)" strokeWidth="2" />}
      {(state === 'fixing' || state === 'testing' || state === 'checking') && (
        <>
          <circle cx="7" cy="7" r="5.5" stroke="var(--line)" strokeWidth="2.5" />
          <path d="M7 1.5A5.5 5.5 0 0 1 12.5 7" stroke="var(--gold)" strokeWidth="2.5" className="origin-center animate-spin" />
        </>
      )}
    </svg>
    {label}
  </span>
);
