import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { dayAndTime, plural } from '../lib/format';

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
      setError(err instanceof Error ? err.message : 'The reports could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const active = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  const title = active ? (active.summary.isDryRun ? 'A dry run' : `${plural(active.summary.verifiedFixedOnBranchCount, 'issue')} fixed`) : 'Reports';
  const numbers: Array<[string, string]> = active
    ? [
        ['Issues before the shift', String(active.summary.beforeIssueCount)],
        ['Fixed in drafts', String(active.summary.verifiedFixedOnBranchCount)],
        ['Merged by you', String(active.summary.mergedCount)],
        ['Model cost', `$${active.summary.totalCostUsd.toFixed(2)}`],
      ]
    : [];
  return (
    <div className="page">
      <PageHead title={title} text={active ? `The shift on ${active.summary.repoFullName}, ${dayAndTime(active.createdAt)}.` : 'Each shift ends with a report.'}>
        {active && (
          <a href={`/api/reports/${active.id}/markdown`} className="btn btn-quiet">
            Download as a text file
          </a>
        )}
      </PageHead>

      <StatePanel
        loading={loading && reports.length === 0}
        error={error}
        onRetry={loadReports}
        empty={reports.length === 0}
        emptyTitle="No reports yet"
        emptyDescription="After your first shift you read here what was fixed, and what needs you."
        emptyAction={
          <Link to="/night-shifts/new" className="btn btn-gold">
            Start a shift
          </Link>
        }
      >
        {active && (
          <div className="grid items-start gap-x-14 gap-y-12 lg:grid-cols-[1fr_320px]">
            <div className="min-w-0 space-y-12">
              <dl className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
                {numbers.map(([name, value]) => (
                  <div key={name}>
                    <dt className="text-soft">{name}</dt>
                    <dd className="font-title mt-1 text-[30px] font-semibold leading-none tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>

              {active.summary.attentionFirst.length > 0 && (
                <section>
                  <h2 className="font-title text-[22px] font-semibold">Needs a look</h2>
                  <ul className="mt-2">
                    {active.summary.attentionFirst.map((item) => (
                      <li key={item.taskId} className="border-b border-line py-4 [overflow-wrap:anywhere] last:border-0">
                        <Link to={`/night-shifts/${active.shiftId}/tasks/${item.taskId}`} className="font-semibold hover:underline">
                          {item.filePath}
                        </Link>
                        <p className={item.status === 'needs_you' ? 'text-need' : 'text-soft'}>{item.reason}</p>
                        <p className="text-soft">{item.userActionHint}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section>
                <h2 className="font-title text-[22px] font-semibold">Fixed</h2>
                {active.summary.successes.length === 0 ? (
                  <p className="mt-3 text-soft">No fix passed every check in this shift.</p>
                ) : (
                  <table className="table mt-4">
                    <thead>
                      <tr>
                        <th scope="col">File</th>
                        <th scope="col" className="wide-only">
                          SonarQube rule
                        </th>
                        <th scope="col" className="wide-only">
                          Tries
                        </th>
                        <td />
                      </tr>
                    </thead>
                    <tbody>
                      {active.summary.successes.map((s) => (
                        <tr key={s.taskId}>
                          <th scope="row" className="[overflow-wrap:anywhere]">
                            {s.filePath}
                          </th>
                          <td className="wide-only">{s.sonarRule}</td>
                          <td className="wide-only tabular-nums">{s.attempts}</td>
                          <td>
                            {s.prUrl && (
                              <a href={s.prUrl} target="_blank" rel="noreferrer" className="link" aria-label={`Review ${s.filePath}`}>
                                Review
                              </a>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            <nav aria-label="All reports" className="surface p-3">
              <h2 className="font-title px-4 pb-2 pt-3 text-[22px] font-semibold">All reports</h2>
              {reports.map((report) => (
                <button
                  key={report.id}
                  type="button"
                  aria-current={report.id === active.id ? 'true' : undefined}
                  onClick={() => setSelectedId(report.id)}
                  className={`w-full rounded px-4 py-3 text-left ${report.id === active.id ? 'bg-page' : 'hover:bg-page'}`}
                >
                  <span className={`block font-semibold ${report.id === active.id ? 'text-gold' : ''}`}>{dayAndTime(report.createdAt)}</span>
                  <span className="block text-sm text-soft [overflow-wrap:anywhere]">
                    {report.summary.repoFullName.split('/').pop()}: {plural(report.summary.verifiedFixedOnBranchCount, 'issue')} fixed
                  </span>
                </button>
              ))}
            </nav>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
