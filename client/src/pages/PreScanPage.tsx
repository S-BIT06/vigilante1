import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { PreScanCheckItem, PreScanIssueBucket } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface PreScanRecord {
  id: string;
  repositoryId: string;
  status: string;
  checks: PreScanCheckItem[];
  issuesSummary: {
    totalIssues: number;
    buckets: PreScanIssueBucket[];
  };
  estimatedMinutes: number;
  estimatedCostUsd: number;
  clarifications: string[];
  createdAt: string;
}

export const PreScanPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const repoIdParam = params.get('repoId');

  const [repoId, setRepoId] = useState<string | null>(repoIdParam);
  const [repoFullName, setRepoFullName] = useState<string>('');
  const [scan, setScan] = useState<PreScanRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLatest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const reposRes = await apiRequest<{
        repositories: Array<{ id: string; fullName: string }>;
      }>('/api/repositories');
      const target =
        reposRes.repositories.find((r) => r.id === repoIdParam) ?? reposRes.repositories[0];
      if (!target) {
        setRepoId(null);
        setScan(null);
        setLoading(false);
        return;
      }
      setRepoId(target.id);
      setRepoFullName(target.fullName);

      const latest = await apiRequest<{ prescan: PreScanRecord | null }>(
        `/api/prescans/latest?repositoryId=${encodeURIComponent(target.id)}`,
      );
      setScan(latest.prescan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pre-scan status.');
    } finally {
      setLoading(false);
    }
  }, [repoIdParam]);

  useEffect(() => {
    void loadLatest();
  }, [loadLatest]);

  const runCheckAgain = async () => {
    if (!repoId) return;
    setRunning(true);
    setError(null);
    try {
      const res = await apiRequest<{ prescan: PreScanRecord }>(
        `/api/repositories/${repoId}/prescan`,
        { method: 'POST', body: '{}' },
      );
      setScan(res.prescan);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pre-scan execution failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="page page-narrow">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">
            Pre-Scan {repoFullName ? `· ${repoFullName}` : ''}
          </h1>
        </div>
        {repoId && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="btn btn-quiet"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-gold ${running ? 'animate-spin' : ''}`} />
              {running ? 'Checking…' : 'Check again'}
            </button>
            <button
              type="button"
              onClick={() => navigate(`/night-shifts/new?repoId=${repoId}`)}
              className="btn btn-gold"
            >
              Configure Night Shift
            </button>
          </div>
        )}
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadLatest}
        empty={!repoId}
        emptyTitle="No repository selected"
        emptyDescription="Connect a GitHub repository first so Vigilante can run the 7-point pre-scan checklist."
        emptyAction={
          <Link
            to="/setup"
            className="btn btn-gold"
          >
            Go to Setup Wizard
          </Link>
        }
      >
        {!scan ? (
          <div className="surface p-8 text-center">
            <h2 className="font-title text-lg font-semibold text-ink">
              Ready to scan {repoFullName}
            </h2>
            <p className="mt-2 text-sm text-soft">
              Check access, tokens, tests, branch protection, your server, and what a shift would
              fix.
            </p>
            <button
              type="button"
              onClick={runCheckAgain}
              disabled={running}
              className="btn btn-gold mt-5"
            >
              {running ? 'Scanning…' : 'Run live pre-scan'}
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 7-Item Checklist */}
            <section className="surface p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-title text-base font-semibold text-ink">
                  Readiness Checklist
                </h2>
                <span className="tabular-nums text-xs text-soft">
                  {new Date(scan.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="divide-y divide-line">
                {scan.checks.map((item) => (
                  <div
                    key={item.key}
                    className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex items-start gap-3">
                      {item.status === 'pass' ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
                      ) : item.status === 'warning' ? (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
                      ) : (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-need" />
                      )}
                      <div>
                        <div className="text-sm font-medium text-ink">{item.label}</div>
                        <p className="mt-0.5 text-xs text-soft">{item.detail}</p>
                        {item.status !== 'pass' && (
                          <p className="mt-1 tabular-nums text-xs text-gold">
                            Fix: {item.fixGuidance}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className="rounded shrink-0 self-start border px-2 py-0.5 tabular-nums text-xs"
                      style={{
                        borderColor:
                          item.status === 'pass'
                            ? 'var(--gold)'
                            : item.status === 'warning'
                            ? 'var(--gold)'
                            : 'var(--need)',
                        color:
                          item.status === 'pass'
                            ? 'var(--gold)'
                            : item.status === 'warning'
                            ? 'var(--gold)'
                            : 'var(--need)',
                      }}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Safe Issues Found & Cost Estimate */}
            <section className="grid gap-4 sm:grid-cols-3">
              <div className="surface p-5">
                <div className="tabular-nums text-xs text-soft">
                  Safe Issues Found
                </div>
                <div className="tabular-nums mt-2 text-3xl font-semibold text-gold">
                  {scan.issuesSummary.totalIssues}
                </div>
              </div>
              <div className="surface p-5">
                <div className="tabular-nums text-xs text-soft">
                  Estimated Time
                </div>
                <div className="tabular-nums mt-2 text-3xl font-semibold text-ink">
                  {scan.estimatedMinutes} min
                </div>
              </div>
              <div className="surface p-5">
                <div className="tabular-nums text-xs text-soft">
                  Estimated Cost
                </div>
                <div className="tabular-nums mt-2 text-3xl font-semibold text-gold">
                  ${scan.estimatedCostUsd.toFixed(3)}
                </div>
              </div>
            </section>

            {/* Breakdown by Rule & File */}
            <section className="surface p-6">
              <h2 className="font-title text-base font-semibold text-ink">
                Safe Issues by Rule &amp; File
              </h2>
              {scan.issuesSummary.buckets.length === 0 ? (
                <p className="mt-3 text-sm text-soft">
                  Zero open issues matched your allowed rules (or SonarQube has not analyzed this
                  branch yet).
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {scan.issuesSummary.buckets.map((b) => (
                    <div key={b.rule} className="rounded border border-line bg-page p-4">
                      <div className="flex items-center justify-between">
                        <span className="tabular-nums text-xs font-semibold text-gold">
                          {b.rule}
                        </span>
                        <span className="tabular-nums text-xs text-ink">
                          {b.count} issue{b.count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {b.files.map((f) => (
                          <span
                            key={f}
                            className="rounded border border-line bg-page px-2 py-0.5 tabular-nums text-xs text-soft"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {scan.clarifications.length > 0 && (
                <div className="rounded mt-5 border border-fill/40 bg-fill/10 p-4">
                  <div className="tabular-nums text-xs text-gold">
                    Pre-Shift Clarifications (Resolved before sleep)
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-ink">
                    {scan.clarifications.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
