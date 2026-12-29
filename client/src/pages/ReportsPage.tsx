import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Download } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';

interface MorningReportRecord {
  id: string;
  shiftId: string;
  createdAt: string;
  summary: {
    repoFullName: string;
    branch: string;
    isDryRun: boolean;
    shiftStatus: string;
    beforeIssueCount: number;
    verifiedFixedOnBranchCount: number;
    mergedCount: number;
    afterBranchIssueCount: number;
    totalCostUsd: number;
    totalTokensUsed: number;
    attentionFirst: Array<{
      taskId: string;
      status: string;
      filePath: string;
      sonarRule: string;
      reason: string;
      userActionHint: string;
    }>;
    successes: Array<{
      taskId: string;
      filePath: string;
      sonarRule: string;
      attempts: number;
      prUrl: string | null;
      branchName: string | null;
    }>;
  };
}

export const ReportsPage: React.FC = () => {
  const [reports, setReports] = useState<MorningReportRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ reports: MorningReportRecord[] }>('/api/reports');
      setReports(res.reports);
      if (res.reports[0] && !selectedId) {
        setSelectedId(res.reports[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load morning reports.');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const active = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  return (
    <div className="page">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">
            Morning Reports
          </h1>
        </div>

        {active && (
          <a
            href={`/api/reports/${active.id}/markdown`}
            className="btn btn-gold"
          >
            <Download className="h-3.5 w-3.5" /> Download Markdown
          </a>
        )}
      </div>

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadReports}
        empty={reports.length === 0}
        emptyTitle="No morning reports generated yet"
        emptyDescription="When a night shift finishes or pauses safely, Vigilante generates a failures-first report with Markdown export."
        emptyAction={
          <Link
            to="/night-shifts/new"
            className="btn btn-gold"
          >
            Start night shift
          </Link>
        }
      >
        {active && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Past Nights Sidebar */}
            <aside className="lg:col-span-4 space-y-2">
              <div className="tabular-nums text-xs text-soft">
                History ({reports.length})
              </div>
              {reports.map((rep) => (
                <button
                  key={rep.id}
                  type="button"
                  onClick={() => setSelectedId(rep.id)}
                  className={`surface w-full p-4 text-left ${
                    rep.id === active.id ? 'border-fill bg-panel' : ''
                  }`}
                >
                  <div className="flex items-center justify-between tabular-nums text-xs">
                    <span className="text-gold">{rep.summary.repoFullName}</span>
                    <span className="text-soft">
                      {new Date(rep.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="mt-1 tabular-nums text-xs text-soft">
                    Fixed on branch: {rep.summary.verifiedFixedOnBranchCount} · Attention:{' '}
                    {rep.summary.attentionFirst.length} · ${rep.summary.totalCostUsd.toFixed(4)}
                  </div>
                </button>
              ))}
            </aside>

            {/* Report Content (Failures/Skips/Pauses/Takeovers FIRST) */}
            <div className="lg:col-span-8 space-y-6">
              <section className="grid gap-3 sm:grid-cols-4">
                <div className="surface p-4">
                  <span className="tabular-nums text-xs text-soft">
                    Before (Targeted)
                  </span>
                  <div className="tabular-nums mt-1 text-2xl font-semibold text-ink">
                    {active.summary.beforeIssueCount}
                  </div>
                </div>
                <div className="surface p-4">
                  <span className="tabular-nums text-xs text-soft">
                    Verified on Branches
                  </span>
                  <div className="tabular-nums mt-1 text-2xl font-semibold text-gold">
                    {active.summary.verifiedFixedOnBranchCount}
                  </div>
                </div>
                <div className="surface p-4">
                  <span className="tabular-nums text-xs text-soft">
                    Merged to Base
                  </span>
                  <div className="tabular-nums mt-1 text-2xl font-semibold text-gold">
                    {active.summary.mergedCount}
                  </div>
                </div>
                <div className="surface p-4">
                  <span className="tabular-nums text-xs text-soft">
                    Cost
                  </span>
                  <div className="tabular-nums mt-1 text-2xl font-semibold text-gold">
                    ${active.summary.totalCostUsd.toFixed(4)}
                  </div>
                </div>
              </section>

              {/* 1. Failures, skips, pauses, takeovers FIRST */}
              <section className="surface p-6">
                <div className="flex items-center gap-2 text-gold">
                  <AlertTriangle className="h-4 w-4" />
                  <h2 className="font-title text-base font-semibold text-ink">
                    1. Failures, Skips, Pauses &amp; Takeovers
                  </h2>
                </div>
                {active.summary.attentionFirst.length === 0 ? (
                  <p className="mt-3 text-sm text-soft">
                    None — all tasks completed without skipping or stalling.
                  </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {active.summary.attentionFirst.map((item) => (
                      <div
                        key={item.taskId}
                        className="rounded border border-need/40 bg-page p-4 text-xs"
                      >
                        <div className="flex flex-wrap justify-between gap-2 tabular-nums">
                          <span className="text-ink">{item.filePath}</span>
                          <span className="text-need">{item.status}</span>
                        </div>
                        <p className="mt-1 text-soft">{item.reason}</p>
                        <p className="mt-1 text-gold">Next: {item.userActionHint}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 2. Successes */}
              <section className="surface p-6">
                <div className="flex items-center gap-2 text-gold">
                  <CheckCircle2 className="h-4 w-4" />
                  <h2 className="font-title text-base font-semibold text-ink">
                    2. Verified Fixes
                  </h2>
                </div>
                {active.summary.successes.length === 0 ? (
                  <p className="mt-3 text-sm text-soft">
                    No verified fixes produced in this run.
                  </p>
                ) : (
                  <div className="mt-4 space-y-2.5">
                    {active.summary.successes.map((s) => (
                      <div
                        key={s.taskId}
                        className="rounded flex flex-wrap items-center justify-between gap-2 border border-line bg-page px-4 py-3 text-xs"
                      >
                        <div>
                          <div className="tabular-nums text-ink">{s.filePath}</div>
                          <div className="tabular-nums text-xs text-soft">
                            {s.sonarRule} · {s.attempts} attempt{s.attempts === 1 ? '' : 's'}
                          </div>
                        </div>
                        {s.prUrl ? (
                          <a
                            href={s.prUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="tabular-nums text-gold hover:text-ink"
                          >
                            Open PR →
                          </a>
                        ) : (
                          <span className="tabular-nums text-soft">
                            {s.branchName || 'Dry-run validated'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
