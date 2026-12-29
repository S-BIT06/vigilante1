import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  DEFAULT_SAFE_SONAR_RULES,
  MAX_OPEN_PULL_REQUESTS,
  normalizeRules,
  SAFE_SONAR_RULES,
} from '@vigilante/shared';
import { ApiError, apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Field, Notice } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { dollars, duration, plural } from '../lib/format';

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
  return `${plural(qualifying, 'issue')} in ${plural(files, 'file')} can be fixed.`;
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
      setLoadError(err instanceof Error ? err.message : 'Your repositories could not be loaded.');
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
      setError(err instanceof Error ? err.message : 'The shift could not be started.');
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

  if (startedShift) {
    return (
      <div className="page">
        <PageHead
          title={isDryRun ? 'Nothing was changed' : 'You can turn off your PC'}
          text={`${isDryRun ? 'The dry run is finished' : 'The shift runs on your server'}. ${activeRepo?.fullName}: ${plannedWork(startedShift.preview)}`}
        >
          <button type="button" onClick={() => navigate(`/night-shifts/${startedShift.shiftId}`)} className="btn btn-gold">
            {isDryRun ? 'See the files' : 'Watch it live'}
          </button>
          <Link to="/dashboard" className="btn btn-quiet">
            Go to the dashboard
          </Link>
        </PageHead>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead title="Start a shift" text="It runs on your server. You can turn off your PC as soon as it has started." />

      <StatePanel
        loading={loading}
        error={loadError}
        onRetry={loadRepos}
        empty={repos.length === 0}
        emptyTitle="Connect a repository first"
        emptyDescription="Vigilante needs to know which code to work on."
        emptyAction={
          <Link to="/setup" className="btn btn-gold">
            Connect a repository
          </Link>
        }
      >
        <form onSubmit={handleStart} className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-[1fr_340px]">
          <div className="min-w-0 space-y-9">
            <div>
              <label htmlFor="shift-repo" className="field-label">
                Repository
              </label>
              <select
                id="shift-repo"
                value={selectedRepoId}
                onChange={(e) => {
                  const picked = repos.find((r) => r.id === e.target.value);
                  if (picked) selectRepo(picked);
                }}
                className="field"
              >
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.fullName} ({r.selectedBranch})
                  </option>
                ))}
              </select>
            </div>

            <fieldset>
              <legend className="font-title mb-4 text-[22px] font-semibold">When to stop</legend>
              <div className="grid gap-5 sm:grid-cols-3">
                <Field
                  label="Hours"
                  type="number"
                  min={0.25}
                  max={12}
                  step="0.25"
                  required
                  value={Number.isNaN(windowMinutes) ? '' : windowMinutes / 60}
                  onChange={(v) => setWindowMinutes(Math.round(parseFloat(v) * 60))}
                />
                <Field
                  label="Model cost in dollars"
                  type="number"
                  min={0.5}
                  max={500}
                  step="0.5"
                  required
                  value={Number.isNaN(budgetLimitUsd) ? '' : budgetLimitUsd}
                  onChange={(v) => setBudgetLimitUsd(parseFloat(v))}
                />
                <Field
                  label="Open pull requests"
                  type="number"
                  min={1}
                  max={MAX_OPEN_PULL_REQUESTS}
                  required
                  value={Number.isNaN(maxPullRequests) ? '' : maxPullRequests}
                  onChange={(v) => setMaxPullRequests(parseInt(v, 10))}
                  hint={`${MAX_OPEN_PULL_REQUESTS} at most`}
                />
              </div>
            </fieldset>

            <fieldset>
              <legend className="font-title text-[22px] font-semibold">What may be fixed</legend>
              <p className="mt-1 text-soft">These are SonarQube rules. All of them are small, safe clean-ups.</p>
              <div className="mt-4 grid gap-x-10 sm:grid-cols-2">
                {[...DEFAULT_SAFE_SONAR_RULES, ...extraRules].map((rule) => (
                  <label key={rule} className="flex cursor-pointer items-start gap-3 border-b border-line py-3">
                    <input type="checkbox" checked={allowedRules.includes(rule)} onChange={() => toggleRule(rule)} className="check" />
                    <span>
                      {RULE_NAMES.get(rule) ?? 'Added by you'} <span className="text-soft">{rule}</span>
                    </span>
                  </label>
                ))}
              </div>
              <div className="mt-5 flex items-end gap-3">
                <Field
                  className="min-w-0 flex-1"
                  label="Add a SonarQube rule"
                  value={ruleInput}
                  onChange={setRuleInput}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    addRule();
                  }}
                  placeholder="S1116"
                />
                <button type="button" onClick={addRule} className="btn btn-quiet">
                  Add rule
                </button>
              </div>
            </fieldset>

            <Field
              label="Files to leave alone"
              value={excludedText}
              onChange={setExcludedText}
              hint="Separate patterns with commas."
            />
          </div>

          <aside className="surface px-7 pb-7 pt-6 lg:sticky lg:top-24">
            <h2 className="font-title text-[22px] font-semibold">What will happen</h2>
            <ul className="mt-4 space-y-3">
              {isDryRun ? (
                <li>Vigilante asks SonarQube and lists the files it would fix. Nothing is changed.</li>
              ) : (
                <>
                  <li>
                    One draft pull request per file against {activeRepo?.selectedBranch || 'main'}, with at most {maxPullRequests} open at a time.
                  </li>
                  <li>Each file gets two tries. After that it is left for you.</li>
                  <li>A file without tests is fixed too, and its pull request says so.</li>
                  <li>
                    It stops after {duration(windowMinutes)} or {dollars(budgetLimitUsd)}.
                  </li>
                  <li className="font-semibold">Nothing is merged. Only you do that.</li>
                </>
              )}
            </ul>
            <label className="mt-6 flex cursor-pointer items-start gap-3 border-t border-line pt-5">
              <input type="checkbox" checked={isDryRun} onChange={(e) => setIsDryRun(e.target.checked)} className="check" />
              <span>Only list what would be fixed</span>
            </label>

            <div className="mt-5 grid gap-3">
              {error && <Notice kind="need">{error}</Notice>}
              {warnings.length > 0 && (
                <Notice kind="need">
                  <strong className="font-semibold">Nothing has started yet.</strong>
                  {warnings.map((warning) => (
                    <p key={warning} className="mt-2 text-ink">
                      {warning}
                    </p>
                  ))}
                  <button type="button" disabled={submitting} onClick={() => void startShift(true)} className="btn btn-quiet mt-3 text-ink">
                    Start anyway
                  </button>
                </Notice>
              )}
              <button type="submit" disabled={submitting || allowedRules.length === 0} className="btn btn-gold">
                {submitting ? 'Asking SonarQube…' : isDryRun ? 'List the files' : 'Start the shift'}
              </button>
              <Link to={`/prescan?repoId=${selectedRepoId}`} className="btn btn-quiet">
                Check the repository first
              </Link>
            </div>
          </aside>
        </form>
      </StatePanel>
    </div>
  );
};
