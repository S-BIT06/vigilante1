import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface PullRequestItem {
  id: string;
  repoFullName: string;
  branchName: string;
  title: string;
  status: string;
  githubUrl: string | null;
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

export const PullRequestsPage: React.FC = () => {
  const [filter, setFilter] = useState<'all' | 'ready' | 'needs_you' | 'merged' | 'closed'>('all');
  const [prs, setPrs] = useState<PullRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reasonInput, setReasonInput] = useState('');

  const loadPrs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ pullRequests: PullRequestItem[] }>(
        `/api/pull-requests?status=${filter}`,
      );
      setPrs(res.pullRequests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pull requests.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadPrs();
  }, [loadPrs]);

  const handleSync = async (id: string) => {
    await apiRequest(`/api/pull-requests/${id}/sync`, { method: 'POST', body: '{}' });
    await loadPrs();
  };

  const handleRejectSubmit = async (id: string) => {
    if (!reasonInput.trim()) return;
    await apiRequest(`/api/pull-requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reasonInput }),
    });
    setRejectingId(null);
    setReasonInput('');
    await loadPrs();
  };

  return (
    <div className="page">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">
            Pull Requests
          </h1>
          <p className="mt-1 text-xs text-soft">
            Vigilante never merges automatically. Review evidence below and approve directly on GitHub.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pull request status filter">
          {[
            { key: 'all', label: 'All' },
            { key: 'ready', label: 'Ready' },
            { key: 'needs_you', label: 'Needs you' },
            { key: 'merged', label: 'Merged' },
            { key: 'closed', label: 'Closed' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter === tab.key}
              onClick={() => setFilter(tab.key as typeof filter)}
              className={`px-3 py-1.5 tabular-nums text-xs  ${
                filter === tab.key
                  ? 'border border-fill bg-fill/15 text-gold'
                  : 'border border-line bg-panel text-soft hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadPrs}
        empty={prs.length === 0}
        emptyTitle="No pull requests in this view"
        emptyDescription="Verified pull requests opened by Omega & Tirion will appear here with full test & quality-gate evidence."
        emptyAction={
          <Link
            to="/night-shifts/new"
            className="btn btn-gold"
          >
            Start night shift
          </Link>
        }
      >
        <div className="space-y-4">
          {prs.map((pr) => (
            <article key={pr.id} className="surface p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 tabular-nums text-xs">
                    <span className="text-gold">{pr.repoFullName}</span>
                    <span className="text-soft">·</span>
                    <span className="text-soft">{pr.branchName}</span>
                    <span className="rounded border border-line px-2 py-0.5 text-xs text-gold">
                      {pr.status}
                    </span>
                  </div>
                  <h2 className="font-title mt-2 text-lg font-semibold text-ink">
                    {pr.title}
                  </h2>
                </div>

                <div className="flex flex-wrap gap-2">
                  {pr.githubUrl && (
                    <a
                      href={pr.githubUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-gold"
                    >
                      Review on GitHub <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSync(pr.id)}
                    className="btn btn-quiet"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-gold" /> Sync
                  </button>
                  {pr.status !== 'rejected' && (
                    <button
                      type="button"
                      onClick={() => setRejectingId(rejectingId === pr.id ? null : pr.id)}
                      className="rounded border border-need/50 bg-need/10 px-3 py-2 tabular-nums text-xs text-need hover:bg-need/20"
                    >
                      Reject with reason
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-2 text-xs">
                <div>
                  <span className="tabular-nums text-soft">
                    What Changed
                  </span>
                  <p className="mt-1 text-ink">{pr.evidence.whatChanged}</p>
                </div>
                <div>
                  <span className="tabular-nums text-soft">
                    Why It Is Safe
                  </span>
                  <p className="mt-1 text-soft">{pr.evidence.whySafe}</p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-3 tabular-nums text-xs">
                {pr.evidence.untested ? (
                  <span className="flex items-center gap-1 text-gold">
                    <AlertTriangle className="h-3.5 w-3.5" /> No test covers this file
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-gold">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Tests:{' '}
                    {pr.evidence.testsPassed ? 'Pass' : 'Fail'}
                  </span>
                )}
                <span className="flex items-center gap-1 text-gold">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Quality Gate: {pr.evidence.qualityGate}
                </span>
                <span className="flex items-center gap-1 text-gold">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Issue Gone:{' '}
                  {pr.evidence.issueGone ? 'Verified' : 'No'}
                </span>
              </div>

              {pr.rejectionReason && (
                <div className="rounded mt-4 flex items-center gap-2 border border-need/40 bg-need/10 p-3 text-xs text-need">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>Suppressed for this repository: {pr.rejectionReason}</span>
                </div>
              )}

              {rejectingId === pr.id && (
                <div className="rounded mt-4 border border-line bg-page p-4">
                  <label className="block tabular-nums text-xs text-gold">
                    Why should Vigilante stop proposing this kind of fix on {pr.repoFullName}?
                  </label>
                  <p className="mt-1 text-xs text-soft">
                    This closes the pull request on GitHub and switches its rules off for this repository.
                  </p>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={reasonInput}
                      onChange={(e) => setReasonInput(e.target.value)}
                      placeholder="e.g., Intentional side-effect or rule noisy in legacy files"
                      className="rounded flex-1 border border-line bg-page px-3 py-2 text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={() => handleRejectSubmit(pr.id)}
                      className="rounded border border-need bg-need/20 px-4 py-2 text-xs font-semibold text-need"
                    >
                      Confirm rejection
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      </StatePanel>
    </div>
  );
};
