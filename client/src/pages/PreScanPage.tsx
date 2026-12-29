import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { SAFE_SONAR_RULES, type PreScanCheckItem, type PreScanIssueBucket } from '@vigilante/shared';
import { apiRequest } from '../lib/api';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { dayAndTime, duration, plural } from '../lib/format';

const RULE_NAMES = new Map<string, string>(SAFE_SONAR_RULES.map((rule) => [rule.key, rule.name]));
const STATUS = { pass: 'Ready', warning: 'Worth a look', fail: 'In the way' };
const ORDER = { fail: 0, warning: 1, pass: 2 };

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
  const [repos, setRepos] = useState<Array<{ id: string; fullName: string }>>([]);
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
      setRepos(reposRes.repositories);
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
      setError(err instanceof Error ? err.message : 'The check could not be loaded.');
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
      setError(err instanceof Error ? err.message : 'The repository could not be checked.');
    } finally {
      setRunning(false);
    }
  };

  const blockers = scan?.checks.filter(({ status }) => status !== 'pass').length ?? 0;
  const checks = [...(scan?.checks ?? [])].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  return (
    <div className="page">
      <PageHead
        title={scan ? `${plural(scan.issuesSummary.totalIssues, 'issue')} can be fixed` : 'Check a repository'}
        text={
          scan
            ? `${repoFullName}, checked ${dayAndTime(scan.createdAt)}. ${blockers === 0 ? 'Nothing is in the way of a shift.' : `${plural(blockers, 'thing')} to look at below.`}`
            : 'This shows what a shift would fix, and whether anything is in the way. Nothing is changed.'
        }
      >
        {repoId && !loading && (
          <>
            {scan && (
              <button type="button" onClick={() => navigate(`/night-shifts/new?repoId=${repoId}`)} className="btn btn-gold">
                Start a shift
              </button>
            )}
            <button type="button" onClick={runCheckAgain} disabled={running} className={`btn ${scan ? 'btn-quiet' : 'btn-gold'}`}>
              {running ? 'Checking…' : scan ? 'Check again' : `Check ${repoFullName}`}
            </button>
          </>
        )}
      </PageHead>

      {repos.length > 1 && (
        <div className="mb-10 flex flex-wrap gap-2" role="group" aria-label="Which repository to check">
          {repos.map((r) => (
            <button key={r.id} type="button" aria-pressed={r.id === repoId} disabled={running} onClick={() => navigate(`/prescan?repoId=${r.id}`)} className="choice">
              {r.fullName}
            </button>
          ))}
        </div>
      )}

      <StatePanel
        loading={loading}
        error={error}
        onRetry={loadLatest}
        empty={!repoId}
        emptyTitle="Connect a repository first"
        emptyDescription="Then you can see what Vigilante would fix in it."
        emptyAction={
          <Link to="/setup" className="btn btn-gold">
            Connect a repository
          </Link>
        }
      >
        {scan && (
          <div className="grid items-start gap-x-14 gap-y-12 lg:grid-cols-2">
            <section>
              <h2 className="font-title text-[22px] font-semibold">Is everything ready?</h2>
              <ul className="mt-2">
                {checks.map((item) => (
                  <li key={item.key} className="grid grid-cols-[26px_1fr] border-b border-line py-4 last:border-0">
                    <svg width="16" height="16" viewBox="0 0 14 14" fill="none" role="img" aria-label={STATUS[item.status]} className="mt-1">
                      {item.status === 'pass' && <path d="M1.5 7.5L5.5 11.5L12.5 3" stroke="var(--gold)" strokeWidth="2.2" />}
                      {item.status === 'warning' && <path d="M7 2.2L12.3 11.8H1.7Z" stroke="var(--gold)" strokeWidth="1.6" />}
                      {item.status === 'fail' && <path d="M7 1L13.5 12.5H.5Z" fill="var(--need)" />}
                    </svg>
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <div className={`font-semibold ${item.status === 'fail' ? 'text-need' : ''}`}>{item.label}</div>
                      <p className="text-soft">{item.detail}</p>
                      {item.status !== 'pass' && <p className="mt-1">{item.fixGuidance}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section className="min-w-0">
              <h2 className="font-title text-[22px] font-semibold">What would be fixed</h2>
              {scan.issuesSummary.buckets.length === 0 ? (
                <p className="mt-4 text-soft">No open issue matches your allowed rules, or SonarQube has not scanned this branch yet.</p>
              ) : (
                <>
                  <p className="mt-2 text-soft">
                    About {duration(scan.estimatedMinutes)} and ${scan.estimatedCostUsd.toFixed(2)} of model cost.
                  </p>
                  <div className="mt-2">
                    {scan.issuesSummary.buckets.map(({ rule, count, files }) => (
                      <details key={rule} className="group border-b border-line last:border-0">
                        <summary className="flex list-none items-center justify-between gap-4 py-4 [&::-webkit-details-marker]:hidden">
                          <span>
                            <span className="font-semibold">{RULE_NAMES.get(rule.replace(/^.*:/, '')) ?? rule}</span> <span className="text-soft">{rule}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-3 tabular-nums">
                            {plural(count, 'issue')}
                            <ChevronDown aria-hidden="true" className="h-4 w-4 text-gold transition-transform group-open:rotate-180" />
                          </span>
                        </summary>
                        <ul className="space-y-1 pb-4 text-soft [overflow-wrap:anywhere]">
                          {files.map((file) => (
                            <li key={file}>{file}</li>
                          ))}
                        </ul>
                      </details>
                    ))}
                  </div>
                </>
              )}
              {scan.clarifications.length > 0 && (
                <div className="mt-8">
                  <h3 className="font-title text-lg font-semibold">Good to know</h3>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5">
                    {scan.clarifications.map((text) => (
                      <li key={text}>{text}</li>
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
