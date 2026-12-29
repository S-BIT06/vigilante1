import React from 'react';
import { recent } from '../../lib/format';

export interface TraceNode {
  step: string;
  status: string;
  detail: string;
  at: string;
}

const MARK: Record<string, React.ReactNode> = {
  passed: <path d="M1.5 7.5L5.5 11.5L12.5 3" stroke="var(--gold)" strokeWidth="2.2" />,
  failed: <path d="M7 1L13.5 12.5H.5Z" fill="var(--need)" />,
};

/** What was done with a file, step by step. */
export const TraceTree: React.FC<{ nodes: TraceNode[] }> = ({ nodes }) =>
  nodes.length === 0 ? (
    <p className="text-soft">Nothing has happened with this file yet.</p>
  ) : (
    <ol>
      {nodes.map(({ step, status, detail, at }, i) => (
        <li key={i} className="grid grid-cols-[84px_24px_1fr] border-b border-line py-3.5 last:border-0">
          <time dateTime={at} className="tabular-nums text-soft">
            {recent(at)}
          </time>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className="mt-1.5">
            {MARK[status] ?? <circle cx="7" cy="7" r="4" stroke="var(--soft)" strokeWidth="1.5" />}
          </svg>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <div className={`font-medium ${status === 'failed' ? 'text-need' : ''}`}>{step}</div>
            {detail && <p className="mt-0.5 text-sm text-soft">{detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
