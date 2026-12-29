import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, Notice } from '../components/ui/Field';
import { DiffViewer } from '../components/ui/DiffViewer';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { apiRequest } from '../lib/api';
import { plural } from '../lib/format';

interface PullRequestItem {
  id: string;
  repoFullName: string;
  title: string;
  status: string;
  githubUrl: string | null;
  githubPrNumber: number | null;
  rejectionReason: string | null;
  evidence: {
    whatChanged: string;
    whySafe: string;
    testsPassed: boolean;
    /** No test covers the file. Missing in entries of earlier versions. */
    untested?: boolean;
    qualityGate: string;
    issueGone: boolean;
  };
}

const FILTERS = [
  { key: 'ready', label: 'To review' },
  { key: 'needs_you', label: 'Needs you' },
  { key: 'merged', label: 'Merged' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
];
const STATUS: Record<string, string> = { ready: 'To review', needs_you: 'Needs you', merged: 'Merged', closed: 'Closed', rejected: 'Turned down' };

const messageOf = (err: unknown, otherwise: string) => (err instanceof Error ? err.message : otherwise);

const Checks: React.FC<{ evidence: PullRequestItem['evidence'] }> = ({ evidence }) => {
  const checks: Array<[ok: boolean, text: string]> = [
    evidence.untested ? [false, 'No test covers this file'] : [evidence.testsPassed, evidence.testsPassed ? 'Tests passed' : 'Tests failed'],
    [evidence.qualityGate === 'OK', evidence.qualityGate === 'OK' ? 'SonarQube check passed' : `SonarQube check: ${evidence.qualityGate}`],
    [evidence.issueGone, evidence.issueGone ? 'The issue is gone' : 'The issue is still there'],
  ];
  return (
    <ul className="flex flex-wrap gap-x-7 gap-y-1.5">
      {checks.map(([ok, text]) => (
        <li key={text} className={`flex items-center gap-2 ${ok ? '' : 'text-need'}`}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            {ok ? <path d="M1.5 7.5L5.5 11.5L12.5 3" stroke="var(--gold)" strokeWidth="2.2" /> : <path d="M7 1L13.5 12.5H.5Z" fill="var(--need)" />}
          </svg>
          {text}
        </li>
      ))}
    </ul>
  );
};

const PullRequestCard: React.FC<{ pr: PullRequestItem; onChanged: () => Promise<void> }> = ({ pr, onChanged }) => {
  const [open, setOpen] = useState<'change' | 'reject' | null>(null);
  const [diff, setDiff] = useState<string | null>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attempt = async (what: () => Promise<unknown>, otherwise: string) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (err) {
      setError(messageOf(err, otherwise));
    } finally {
      setBusy(false);
    }
  };
  const showChange = () => {
    setOpen(open === 'change' ? null : 'change');
    if (diff !== undefined || open === 'change') return;
    void attempt(async () => {
      setDiff((await apiRequest<{ diff: string | null }>(`/api/pull-requests/${pr.id}/changes`)).diff);
    }, 'The change could not be loaded.');
  };
  const sync = () =>
    attempt(async () => {
      await apiRequest(`/api/pull-requests/${pr.id}/sync`, { method: 'POST', body: '{}' });
      await onChanged();
    }, 'GitHub could not be asked.');
  const reject = (e: React.FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      await apiRequest(`/api/pull-requests/${pr.id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
      await onChanged();
    }, 'The pull request could not be turned down.');
  };
  const decided = pr.status === 'rejected' || pr.status === 'merged' || pr.status === 'closed';

  return (
    <article className="border-b border-line py-8 first:pt-0 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
        <div className="min-w-0 flex-[1_1_420px]">
          <p className="text-soft">
            {pr.repoFullName}
            {pr.githubPrNumber ? `, number ${pr.githubPrNumber}` : ''}
          </p>
          <h2 className="font-title mt-1 text-[22px] font-semibold leading-snug [overflow-wrap:anywhere]">{pr.title}</h2>
        </div>
        <span className={`font-semibold ${decided ? 'text-soft' : 'text-gold'}`}>{STATUS[pr.status] ?? pr.status}</span>
      </div>
      <p className="mt-3 max-w-[80ch]">{pr.evidence.whatChanged}</p>
      <p className="mt-1 max-w-[80ch] text-soft">{pr.evidence.whySafe}</p>
      <div className="mt-4">
        <Checks evidence={pr.evidence} />
      </div>
      {pr.rejectionReason && <p className="mt-4 text-need">You turned this kind of fix down: {pr.rejectionReason}</p>}

      <div className="mt-5 flex flex-wrap gap-3">
        {pr.githubUrl && (
          <a href={pr.githubUrl} target="_blank" rel="noreferrer" className={`btn ${decided ? 'btn-quiet' : 'btn-gold'}`}>
            {decided ? 'Open on GitHub' : 'Review on GitHub'}
          </a>
        )}
        <button type="button" aria-expanded={open === 'change'} onClick={showChange} className="btn btn-quiet">
          {open === 'change' ? 'Hide the change' : 'See the change'}
        </button>
        {!decided && (
          <>
            <button type="button" disabled={busy} onClick={() => void sync()} className="btn btn-quiet">
              Update from GitHub
            </button>
            <button type="button" aria-expanded={open === 'reject'} onClick={() => setOpen(open === 'reject' ? null : 'reject')} className="btn btn-need">
              Turn down
            </button>
          </>
        )}
      </div>

      {error && (
        <div className="mt-5">
          <Notice kind="need">{error}</Notice>
        </div>
      )}
      {open === 'change' && diff !== undefined && (
        <div className="arrive mt-5">
          {diff ? <DiffViewer diffText={diff} /> : <p className="text-soft">The change can only be seen on GitHub.</p>}
        </div>
      )}
      {open === 'reject' && (
        <form onSubmit={reject} className="arrive surface mt-5 max-w-[760px] p-6">
          <Field
            label="Why should Vigilante stop fixing this?"
            required
            value={reason}
            onChange={setReason}
            hint={`This closes the pull request on GitHub and switches its rules off for ${pr.repoFullName}.`}
          />
          <button type="submit" disabled={busy || !reason.trim()} className="btn btn-need mt-4">
            Close it and stop this kind of fix
          </button>
        </form>
      )}
    </article>
  );
};

export const PullRequestsPage: React.FC = () => {
  const [filter, setFilter] = useState('ready');
  const [prs, setPrs] = useState<PullRequestItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPrs((await apiRequest<{ pullRequests: PullRequestItem[] }>('/api/pull-requests')).pullRequests);
    } catch (err) {
      setError(messageOf(err, 'The pull requests could not be loaded.'));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const inFilter = (key: string) => (prs ?? []).filter(({ status }) => key === 'all' || status === key || (key === 'closed' && status === 'rejected'));
  const shown = inFilter(filter);
  const waiting = inFilter('ready').length;
  return (
    <div className="page">
      <PageHead
        title={prs && waiting > 0 ? `${plural(waiting, 'fix', 'fixes')} to review` : 'Pull requests'}
        text="Every fix is a draft on GitHub. Vigilante never merges one, only you do."
      />
      <div className="mb-10 flex flex-wrap gap-2" role="group" aria-label="Which pull requests to show">
        {FILTERS.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className="choice">
            {label}
            {prs && <span className="ml-2 tabular-nums">{inFilter(key).length}</span>}
          </button>
        ))}
      </div>
      <StatePanel
        loading={!prs && !error}
        error={error}
        onRetry={() => void load()}
        empty={shown.length === 0}
        emptyTitle={filter === 'ready' ? 'Nothing to review' : 'No pull requests here'}
        emptyDescription="The fixes of your next shift appear here, each with its checks."
        emptyAction={
          <Link to="/night-shifts/new" className="btn btn-gold">
            Start a shift
          </Link>
        }
      >
        {shown.map((pr) => (
          <PullRequestCard key={pr.id} pr={pr} onChanged={load} />
        ))}
      </StatePanel>
    </div>
  );
};
