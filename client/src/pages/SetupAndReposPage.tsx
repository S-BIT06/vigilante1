import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, CheckCircle2, Edit3, Github, Loader2, Shield } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';

interface RepoRecord {
  id: string;
  githubOwner: string;
  githubName: string;
  fullName: string;
  selectedBranch: string;
  sonarProjectKey: string | null;
  sonarOrg: string | null;
  allowedRules: string[];
  excludedPaths: string[];
  isDefaultFromGithub: boolean;
}

interface IntegrationsState {
  github: { connected: boolean; username?: string; last4?: string };
  sonarqube: { connected: boolean; last4?: string };
}

interface GitHubRepoOption {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export const SetupAndReposPage: React.FC<{ mode: 'setup' | 'repositories' }> = ({ mode }) => {
  const { user, refreshSession } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationsState | null>(null);
  const [repos, setRepos] = useState<RepoRecord[]>([]);
  const [ghRepos, setGhRepos] = useState<GitHubRepoOption[]>([]);
  const [suggestedDefault, setSuggestedDefault] = useState<string | null>(null);

  // Resumable wizard step (1..4) persisted per user in localStorage
  const stepStorageKey = user ? `vigilante_setup_step_${user.id}` : 'vigilante_setup_step';
  const [step, setStep] = useState<number>(() => {
    const saved = Number(window.localStorage.getItem(stepStorageKey) || '1');
    return saved >= 1 && saved <= 4 ? saved : 1;
  });

  // Form states
  const [ghPat, setGhPat] = useState('');
  const [sonarToken, setSonarToken] = useState('');
  const [sonarProjectKey, setSonarProjectKey] = useState('');
  const [ownerInput, setOwnerInput] = useState('');
  const [repoInput, setRepoInput] = useState('');
  const [branchInput, setBranchInput] = useState('main');
  const [sonarOrg, setSonarOrg] = useState('');
  // The connected repository being edited; null while a new one is added
  const [editingId, setEditingId] = useState<string | null>(null);

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const setWizardStep = (next: number) => {
    setStep(next);
    window.localStorage.setItem(stepStorageKey, String(next));
  };

  const editRepo = (repo: RepoRecord) => {
    setEditingId(repo.id);
    setOwnerInput(repo.githubOwner);
    setRepoInput(repo.githubName);
    setBranchInput(repo.selectedBranch);
    setSonarProjectKey(repo.sonarProjectKey || '');
    setSonarOrg(repo.sonarOrg || '');
  };

  const addAnotherRepo = () => {
    setEditingId(null);
    setOwnerInput(user?.defaultGithubOwner || '');
    setRepoInput('');
    setBranchInput('main');
    setSonarProjectKey('');
    setSonarOrg('');
    setFeedback(null);
  };

  const loadData = useCallback(async (keepId?: string) => {
    setLoading(true);
    setError(null);
    try {
      const [intRes, repoRes, ghRes] = await Promise.all([
        apiRequest<IntegrationsState>('/api/integrations'),
        apiRequest<{ repositories: RepoRecord[] }>('/api/repositories'),
        apiRequest<{
          connected: boolean;
          defaultGithubOwner: string | null;
          suggestedDefaultRepo?: string | null;
          repos: GitHubRepoOption[];
        }>('/api/github/repos').catch(() => ({
          connected: false,
          defaultGithubOwner: user?.defaultGithubOwner ?? null,
          suggestedDefaultRepo: null,
          repos: [],
        })),
      ]);

      setIntegrations(intRes);
      setRepos(repoRes.repositories);
      setGhRepos(ghRes.repos || []);
      setSuggestedDefault(ghRes.suggestedDefaultRepo ?? null);

      const shown = repoRes.repositories.find((r) => r.id === keepId) ?? repoRes.repositories[0];
      if (shown) {
        editRepo(shown);
      } else if (ghRes.repos?.[0]) {
        setOwnerInput(ghRes.repos[0].owner);
        setRepoInput(ghRes.repos[0].name);
        setBranchInput(ghRes.repos[0].defaultBranch || 'main');
      } else if (user?.defaultGithubOwner) {
        setOwnerInput(user.defaultGithubOwner);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load repository configuration.');
    } finally {
      setLoading(false);
    }
  }, [user?.defaultGithubOwner]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveGithubToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Verifying GitHub access…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/github-token', {
        method: 'POST',
        body: JSON.stringify({ token: ghPat }),
      });
      setGhPat('');
      await refreshSession();
      await loadData();
      setFeedback({ kind: 'ok', text: 'GitHub connected and encrypted.' });
      if (mode === 'setup') setWizardStep(2);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'GitHub check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveSonar = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Validating SonarQube Cloud token…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/sonarqube', {
        method: 'POST',
        body: JSON.stringify({ token: sonarToken }),
      });
      setSonarToken('');
      await loadData();
      setFeedback({ kind: 'ok', text: 'SonarQube Cloud token verified & saved.' });
      if (mode === 'setup') setWizardStep(3);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'SonarQube check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Saving target repository…');
    setFeedback(null);
    try {
      const choices = {
        githubOwner: ownerInput,
        githubName: repoInput,
        selectedBranch: branchInput,
      };
      const { repository } = editingId
        ? await apiRequest<{ repository: RepoRecord }>(`/api/repositories/${editingId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              ...choices,
              sonarProjectKey: sonarProjectKey || null,
              sonarOrg: sonarOrg || null,
            }),
          })
        : await apiRequest<{ repository: RepoRecord }>('/api/repositories', {
            method: 'POST',
            body: JSON.stringify({
              ...choices,
              defaultBranch: branchInput,
              sonarProjectKey: sonarProjectKey || undefined,
              sonarOrg: sonarOrg || undefined,
            }),
          });
      await loadData(repository.id);
      setFeedback({ kind: 'ok', text: `${ownerInput}/${repoInput} (${branchInput}) is connected.` });
      if (mode === 'setup') setWizardStep(4);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save repository.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const editingRepo = repos.find((r) => r.id === editingId);
  const stepsMeta = [
    { num: 1, label: 'Connect GitHub', done: Boolean(integrations?.github.connected) },
    { num: 2, label: 'SonarQube Cloud', done: Boolean(integrations?.sonarqube.connected) },
    { num: 3, label: 'Repo & Branch', done: repos.length > 0 },
    { num: 4, label: 'Pre-Scan', done: false },
  ];

  return (
    <div className="page page-narrow">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="tabular-nums text-xs text-soft">
            {mode === 'setup' ? 'First-Time Setup Wizard' : 'Repository Target & Integrations'}
          </span>
          <h1 className="page-title">
            {mode === 'setup' ? 'Configure Night Shift' : 'Repositories'}
          </h1>
        </div>
        {editingId && (
          <Link
            to={`/prescan?repoId=${editingId}`}
            className="btn btn-gold"
          >
            Run Pre-scan
          </Link>
        )}
      </div>

      <StatePanel loading={loading} error={error} onRetry={() => void loadData()}>
        {/* Wizard Progress Bar */}
        <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stepsMeta.map((s) => {
            const active = mode === 'setup' && step === s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => (mode === 'setup' ? setWizardStep(s.num) : undefined)}
                className={`surface flex items-center gap-2 px-3 py-2.5 text-left ${
                  active ? 'border-fill bg-panel' : ''
                }`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center tabular-nums text-xs ${
                    s.done
                      ? 'bg-fill/20 text-gold'
                      : active
                      ? 'bg-fill text-on-fill font-bold'
                      : 'bg-line text-soft'
                  }`}
                >
                  {s.done ? <Check className="h-3 w-3" /> : s.num}
                </span>
                <span className="truncate text-xs text-ink">{s.label}</span>
              </button>
            );
          })}
        </div>

        {feedback && (
          <div
            role="status"
            className={`mb-5 border px-4 py-3 text-xs ${
              feedback.kind === 'ok'
                ? 'border-fill/40 bg-fill/10 text-gold'
                : 'border-need/50 bg-need/10 text-need'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {busyMsg && (
          <div className="rounded mb-5 flex items-center gap-2 border border-line bg-page px-4 py-3 tabular-nums text-xs text-gold">
            <Loader2 className="h-4 w-4 animate-spin" />
            {busyMsg}
          </div>
        )}

        <div className="space-y-6">
          {/* Step 1: GitHub */}
          {(mode === 'repositories' || step === 1) && (
            <section className="surface p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Github className="h-5 w-5 text-gold" />
                  <h2 className="font-title text-lg font-semibold text-ink">
                    1. Connect GitHub
                  </h2>
                </div>
                {integrations?.github.connected && (
                  <span className="flex items-center gap-1.5 tabular-nums text-xs text-gold">
                    <CheckCircle2 className="h-4 w-4" /> Connected as @{integrations.github.username}
                  </span>
                )}
              </div>
              <p className="mt-2 text-sm text-soft">
                Vigilante needs to read the code, push fix branches, and open draft pull requests.
              </p>

              <div className="mt-4 flex flex-wrap gap-3">
                <a
                  href="/api/auth/github"
                  className="btn btn-quiet inline-flex"
                >
                  <Github className="h-4 w-4 text-gold" />
                  {integrations?.github.connected ? 'Reconnect via GitHub OAuth' : 'Connect with GitHub OAuth'}
                </a>
                {mode === 'setup' && integrations?.github.connected && (
                  <button
                    type="button"
                    onClick={() => setWizardStep(2)}
                    className="btn btn-gold"
                  >
                    Continue to Step 2
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveGithubToken} className="mt-5 border-t border-line pt-4">
                <label htmlFor="gh-pat" className="block tabular-nums text-xs text-soft">
                  Or paste a fine-grained GitHub token
                </label>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="gh-pat"
                    type="password"
                    value={ghPat}
                    onChange={(e) => setGhPat(e.target.value)}
                    placeholder="github_pat_..."
                    className="rounded flex-1 border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!ghPat.trim()}
                    className="btn btn-quiet disabled:opacity-40"
                  >
                    Save token
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Step 2: SonarQube Cloud */}
          {(mode === 'repositories' || step === 2) && (
            <section className="surface p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Shield className="h-5 w-5 text-gold" />
                  <h2 className="font-title text-lg font-semibold text-ink">
                    2. Connect SonarQube Cloud
                  </h2>
                </div>
                {integrations?.sonarqube.connected && (
                  <span className="tabular-nums text-xs text-gold">
                    Token saved (••••{integrations.sonarqube.last4})
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveSonar} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="sonar-token" className="block tabular-nums text-xs text-soft">
                    SonarQube Cloud Token
                  </label>
                  <input
                    id="sonar-token"
                    type="password"
                    required={!integrations?.sonarqube.connected}
                    value={sonarToken}
                    onChange={(e) => setSonarToken(e.target.value)}
                    placeholder="squ_..."
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="btn btn-gold"
                  >
                    Verify &amp; Save SonarQube
                  </button>
                  {mode === 'setup' && integrations?.sonarqube.connected && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(3)}
                      className="btn btn-quiet"
                    >
                      Next step
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* Step 3: Repository & Branch (Defaults to logged-in GitHub account, 100% editable!) */}
          {(mode === 'repositories' || step === 3) && (
            <section className="surface p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Edit3 className="h-5 w-5 text-gold" />
                  <h2 className="font-title text-lg font-semibold text-ink">
                    3. Repositories
                  </h2>
                </div>
                {repos.length > 0 && editingId && (
                  <button
                    type="button"
                    onClick={addAnotherRepo}
                    className="btn btn-quiet"
                  >
                    Connect another
                  </button>
                )}
              </div>

              {repos.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Connected repositories">
                  {repos.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={r.id === editingId}
                      onClick={() => editRepo(r)}
                      className={`border px-3 py-2 tabular-nums text-xs ${
                        r.id === editingId
                          ? 'border-fill bg-fill/15 text-gold'
                          : 'border-line bg-panel text-soft hover:text-ink'
                      }`}
                    >
                      {r.fullName} ({r.selectedBranch})
                    </button>
                  ))}
                  {!editingId && (
                    <span className="rounded border border-dashed border-fill px-3 py-2 tabular-nums text-xs text-gold">
                      New repository
                    </span>
                  )}
                </div>
              )}

              {ghRepos.length > 0 && (
                <div className="mt-4">
                  <label htmlFor="gh-repo-picker" className="block tabular-nums text-xs text-soft">
                    Pick from your GitHub repositories {suggestedDefault ? `(Default: ${suggestedDefault})` : ''}
                  </label>
                  <select
                    id="gh-repo-picker"
                    value={`${ownerInput}/${repoInput}`}
                    onChange={(e) => {
                      const picked = ghRepos.find((r) => r.fullName === e.target.value);
                      if (picked) {
                        setOwnerInput(picked.owner);
                        setRepoInput(picked.name);
                        setBranchInput(picked.defaultBranch || 'main');
                        // Another repository has another SonarQube project
                        setSonarProjectKey('');
                      }
                    }}
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2.5 text-sm text-ink focus:border-fill focus:outline-none"
                  >
                    <option value="/">— Select or edit manually below —</option>
                    {ghRepos.map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName} ({r.defaultBranch}) {r.private ? '[private]' : '[public]'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <form onSubmit={handleSaveRepo} className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label htmlFor="repo-owner" className="block tabular-nums text-xs text-soft">
                      GitHub Owner / Org
                    </label>
                    <input
                      id="repo-owner"
                      type="text"
                      required
                      value={ownerInput}
                      onChange={(e) => setOwnerInput(e.target.value)}
                      placeholder={user?.defaultGithubOwner || 'octocat'}
                      className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-name" className="block tabular-nums text-xs text-soft">
                      Repository Name
                    </label>
                    <input
                      id="repo-name"
                      type="text"
                      required
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="my-service"
                      className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="repo-branch" className="block tabular-nums text-xs text-soft">
                      Base Branch
                    </label>
                    <input
                      id="repo-branch"
                      type="text"
                      required
                      value={branchInput}
                      onChange={(e) => setBranchInput(e.target.value)}
                      placeholder="main"
                      className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="repo-sonar-key" className="block tabular-nums text-xs text-soft">
                    SonarQube Project Key
                  </label>
                  <input
                    id="repo-sonar-key"
                    type="text"
                    value={sonarProjectKey}
                    onChange={(e) => setSonarProjectKey(e.target.value)}
                    placeholder={`${ownerInput || 'owner'}_${repoInput || 'repo'}`}
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="repo-sonar-org" className="block tabular-nums text-xs text-soft">
                    SonarQube Organization (found for you if empty)
                  </label>
                  <input
                    id="repo-sonar-org"
                    type="text"
                    value={sonarOrg}
                    onChange={(e) => setSonarOrg(e.target.value)}
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                  />
                </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="btn btn-gold"
                  >
                    {editingId ? 'Save changes' : 'Connect repository'}
                  </button>
                  {mode === 'setup' && repos[0] && (
                    <button
                      type="button"
                      onClick={() => setWizardStep(4)}
                      className="btn btn-quiet"
                    >
                      Next step
                    </button>
                  )}
                </div>
              </form>
            </section>
          )}

          {/* Step 4: Launch Pre-Scan */}
          {mode === 'setup' && step === 4 && (
            <section className="surface p-6">
              <h2 className="font-title text-lg font-semibold text-ink">
                4. Run Pre-Scan Readiness Check
              </h2>
              <p className="mt-2 text-sm text-soft">
                Before launching a night shift, Vigilante checks repository access, SonarQube,
                branch protection, your server, and what it would fix.
              </p>
              <div className="mt-5">
                {editingRepo ? (
                  <button
                    type="button"
                    onClick={() => navigate(`/prescan?repoId=${editingRepo.id}`)}
                    className="btn btn-gold"
                  >
                    Open Pre-Scan for {editingRepo.fullName}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setWizardStep(3)}
                    className="btn btn-quiet"
                  >
                    Choose a repository in Step 3 first
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </StatePanel>
    </div>
  );
};
