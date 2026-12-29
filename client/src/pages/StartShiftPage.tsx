import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Moon, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_SAFE_SONAR_RULES,
  MAX_OPEN_PULL_REQUESTS,
  normalizeRules,
  SAFE_SONAR_RULES,
} from '@vigilante/shared';
import { ApiError, apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface RepoItem {
  id: string;
  fullName: string;
  selectedBranch: string;
  allowedRules: string[];
  excludedPaths: string[];
}

interface ShiftPreviewCounts {
  analysed: boolean;
  qualifying: number;
  files: number;
}

const RULE_NAMES = new Map<string, string>(SAFE_SONAR_RULES.map((rule) => [rule.key, rule.name]));

function plannedWork({ analysed, qualifying, files }: ShiftPreviewCounts): string {
  if (!analysed) return 'SonarQube has not scanned this repository yet, so your server scans it first.';
  return `${qualifying} issue(s) in ${files} file(s) can be fixed.`;
}

export const StartShiftPage: React.FC = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { refreshSession } = useAuth();

  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState(params.get('repoId') || '');
  const [windowMinutes, setWindowMinutes] = useState(480);
  const [budgetLimitUsd, setBudgetLimitUsd] = useState(10);
  const [maxPullRequests, setMaxPullRequests] = useState(MAX_OPEN_PULL_REQUESTS);
  const [allowedRules, setAllowedRules] = useState<string[]>([...DEFAULT_SAFE_SONAR_RULES]);
  const [ruleInput, setRuleInput] = useState('');
  const [excludedText, setExcludedText] = useState('dist/**, node_modules/**, **/*.test.*');
  const [isDryRun, setIsDryRun] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startedShift, setStartedShift] = useState<{
    shiftId: string;
    preview: ShiftPreviewCounts;
  } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const selectRepo = (repo: RepoItem) => {
    setSelectedRepoId(repo.id);
    setAllowedRules(repo.allowedRules);
    setExcludedText(repo.excludedPaths.join(', '));
    setWarnings([]);
  };

  const loadRepos = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<{ repositories: RepoItem[] }>('/api/repositories');
      setRepos(res.repositories);
      const target =
        res.repositories.find((r) => r.id === params.get('repoId')) ?? res.repositories[0];
      if (target) selectRepo(target);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load repositories.');
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    void loadRepos();
  }, [loadRepos]);

  const addRule = () => {
    const [rule] = normalizeRules([ruleInput]);
    if (!rule || !/^S\d{2,6}$/.test(rule)) {
      setError('A SonarQube rule looks like S1128.');
      return;
    }
    setError(null);
    setWarnings([]);
    setRuleInput('');
    setAllowedRules((prev) => (prev.includes(rule) ? prev : [...prev, rule]));
  };

  const toggleRule = (rule: string) => {
    setWarnings([]);
    setAllowedRules((prev) =>
      prev.includes(rule) ? prev.filter((r) => r !== rule) : [...prev, rule],
    );
  };

  const startShift = async (force: boolean) => {
    setError(null);
    setWarnings([]);
    setSubmitting(true);
    try {
      const excludedFiles = excludedText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await apiRequest<{
        shiftId: string;
        preview: ShiftPreviewCounts;
      }>('/api/shifts', {
        method: 'POST',
        body: JSON.stringify({
          repositoryId: selectedRepoId,
          windowMinutes,
          budgetLimitUsd,
          maxPullRequests,
          allowedRules,
          excludedFiles,
          isDryRun,
          force,
        }),
      });

      await refreshSession();
      setStartedShift(res);
    } catch (err) {
      if (err instanceof ApiError && err.data.code === 'confirm_start') {
        setWarnings(err.data.warnings as string[]);
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to start night shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    void startShift(false);
  };

  const extraRules = allowedRules.filter((rule) => !RULE_NAMES.has(rule));
  const activeRepo = repos.find((r) => r.id === selectedRepoId);

  return (
    <div className="page page-narrow">
      <div className="mb-6">
        <h1 className="page-title">
          Start a Night Shift
        </h1>
      </div>

      <StatePanel
        loading={loading}
        error={loadError}
        onRetry={loadRepos}
        empty={repos.length === 0}
        emptyTitle="No repository connected"
        emptyDescription="Connect a GitHub repository in Setup before launching a night shift."
        emptyAction={
          <Link
            to="/setup"
            className="btn btn-gold"
          >
            Open Setup Wizard
          </Link>
        }
      >
        {startedShift ? (
          <div className="surface p-8">
            <div className="flex items-center gap-2 text-gold">
              <Moon className="h-5 w-5" />
              <span className="tabular-nums text-xs">
                {isDryRun ? 'Dry run finished' : 'Night shift running on your server'}
              </span>
            </div>
            <h2 className="font-wide mt-3 text-xl text-ink">
              {isDryRun ? 'Nothing was changed' : 'You can turn off your PC'}
            </h2>
            <p className="mt-2 text-sm text-soft">
              {activeRepo?.fullName}: {plannedWork(startedShift.preview)}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate(`/night-shifts/${startedShift.shiftId}`)}
                className="btn btn-gold"
              >
                {isDryRun ? 'See the list' : 'Watch live night view'}
              </button>
              <Link
                to="/dashboard"
                className="btn btn-quiet"
              >
                Return to dashboard
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleStart} className="space-y-6">
            <section className="surface space-y-5 p-6">
              <div>
                <label htmlFor="shift-repo" className="block tabular-nums text-xs text-soft">
                  Target Repository
                </label>
                <select
                  id="shift-repo"
                  value={selectedRepoId}
                  onChange={(e) => {
                    const picked = repos.find((r) => r.id === e.target.value);
                    if (picked) selectRepo(picked);
                  }}
                  className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2.5 text-sm text-ink focus:border-fill focus:outline-none"
                >
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.fullName} ({r.selectedBranch})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="shift-window" className="block tabular-nums text-xs text-soft">
                    Time Window (min)
                  </label>
                  <input
                    id="shift-window"
                    type="number"
                    min={15}
                    max={720}
                    value={windowMinutes}
                    onChange={(e) => setWindowMinutes(Number(e.target.value))}
                    className="rounded tabular-nums mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="shift-budget" className="block tabular-nums text-xs text-soft">
                    Budget Limit (USD)
                  </label>
                  <input
                    id="shift-budget"
                    type="number"
                    min={0.5}
                    max={500}
                    step="0.5"
                    value={budgetLimitUsd}
                    onChange={(e) => setBudgetLimitUsd(Number(e.target.value))}
                    className="rounded tabular-nums mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="shift-max-prs" className="block tabular-nums text-xs text-soft">
                    Open Pull Requests (max {MAX_OPEN_PULL_REQUESTS})
                  </label>
                  <input
                    id="shift-max-prs"
                    type="number"
                    min={1}
                    max={MAX_OPEN_PULL_REQUESTS}
                    value={maxPullRequests}
                    onChange={(e) => setMaxPullRequests(Number(e.target.value))}
                    className="rounded tabular-nums mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                </div>
              </div>

              <div>
                <span className="block tabular-nums text-xs text-soft">
                  Allowed SonarQube Rules
                </span>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {[...DEFAULT_SAFE_SONAR_RULES, ...extraRules].map((rule) => (
                    <label
                      key={rule}
                      className="rounded flex items-center gap-2 border border-line bg-page px-3 py-2 tabular-nums text-xs text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={allowedRules.includes(rule)}
                        onChange={() => toggleRule(rule)}
                        className="accent-fill"
                      />
                      <span className="text-gold">{rule}</span>
                      <span className="text-soft">{RULE_NAMES.get(rule) ?? 'Added by you'}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    aria-label="Add a SonarQube rule"
                    value={ruleInput}
                    onChange={(e) => setRuleInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      addRule();
                    }}
                    placeholder="Add a rule, for example S1116"
                    className="rounded tabular-nums flex-1 border border-line bg-page px-3.5 py-2 text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={addRule}
                    className="btn btn-quiet"
                  >
                    Add rule
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="shift-excluded" className="block tabular-nums text-xs text-soft">
                  Excluded Files (comma-separated)
                </label>
                <input
                  id="shift-excluded"
                  type="text"
                  value={excludedText}
                  onChange={(e) => setExcludedText(e.target.value)}
                  className="rounded tabular-nums mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-xs text-ink"
                />
              </div>

              {/* P2 Dry run switch */}
              <label className="rounded flex items-start gap-3 border border-line bg-page p-4">
                <input
                  type="checkbox"
                  checked={isDryRun}
                  onChange={(e) => setIsDryRun(e.target.checked)}
                  className="mt-1 accent-fill"
                />
                <div>
                  <span className="text-sm font-semibold text-gold">
                    Dry run (list planned fixes without changing code or opening PRs)
                  </span>
                  <p className="mt-0.5 text-xs text-soft">
                    Checks SonarQube and lists the files a night shift would fix.
                  </p>
                </div>
              </label>
            </section>

            {/* Guardrails Summary: Exactly what WILL and WILL NOT happen */}
            <section className="surface p-6">
              <div className="flex items-center gap-2 text-gold">
                <ShieldCheck className="h-5 w-5" />
                <h2 className="font-title text-base font-semibold text-ink">
                  Exact Shift Contract
                </h2>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 text-xs">
                <div className="rounded border border-fill/30 bg-fill/5 p-4">
                  <div className="tabular-nums text-gold">
                    What WILL happen
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-ink">
                    <li>
                      {isDryRun
                        ? 'Plan targeted fixes for allowed rules only.'
                        : `Create isolated branches from ${activeRepo?.selectedBranch || 'main'}, modifying strictly one file per task.`}
                    </li>
                    <li>Run up to 2 attempts per issue, stopping at ${budgetLimitUsd.toFixed(2)} or {windowMinutes} min.</li>
                    <li>
                      Open one draft pull request per file, with at most {maxPullRequests} open at a
                      time. A file without tests is fixed too, and its pull request says so.
                    </li>
                  </ul>
                </div>
                <div className="rounded border border-need/30 bg-need/5 p-4">
                  <div className="tabular-nums text-need">
                    What WILL NOT happen
                  </div>
                  <ul className="mt-2 list-disc space-y-1.5 pl-4 text-ink">
                    <li>Vigilante will NEVER merge a pull request automatically.</li>
                    <li>It will NEVER touch excluded paths or disallowed rules.</li>
                    <li>API tokens and secrets will NEVER enter test environments or logs.</li>
                  </ul>
                </div>
              </div>

              {error && (
                <div role="alert" className="rounded mt-6 border border-need/50 bg-need/10 px-4 py-3 text-sm text-need">
                  {error}
                </div>
              )}

              {warnings.length > 0 && (
                <div role="alert" className="rounded mt-6 border border-fill/50 bg-fill/10 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-gold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Nothing has started yet
                  </div>
                  {warnings.map((warning) => (
                    <p key={warning} className="mt-2 text-sm text-ink">
                      {warning}
                    </p>
                  ))}
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void startShift(true)}
                    className="mt-3 btn btn-quiet"
                  >
                    Start anyway
                  </button>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
                <Link
                  to="/prescan"
                  className="btn btn-quiet"
                >
                  Back to Pre-scan
                </Link>
                <button
                  type="submit"
                  disabled={submitting || allowedRules.length === 0}
                  className="btn btn-gold"
                >
                  {submitting
                    ? 'Launching…'
                    : isDryRun
                    ? 'Start dry run'
                    : 'Start night shift'}
                </button>
              </div>
            </section>
          </form>
        )}
      </StatePanel>
    </div>
  );
};
