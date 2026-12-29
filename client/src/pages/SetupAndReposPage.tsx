import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Github } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Field, Notice } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { plural } from '../lib/format';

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

  /** The form for a new repository is open, on the page of all repositories. */
  const [adding, setAdding] = useState(false);

  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const busy = busyMsg !== null;

  const setWizardStep = (next: number) => {
    setStep(next);
    window.localStorage.setItem(stepStorageKey, String(next));
  };

  const editRepo = (repo: RepoRecord) => {
    setAdding(false);
    setEditingId(repo.id);
    setOwnerInput(repo.githubOwner);
    setRepoInput(repo.githubName);
    setBranchInput(repo.selectedBranch);
    setSonarProjectKey(repo.sonarProjectKey || '');
    setSonarOrg(repo.sonarOrg || '');
  };

  const closeForm = () => {
    setAdding(false);
    setEditingId(null);
  };

  const addAnotherRepo = () => {
    setAdding(true);
    setEditingId(null);
    setOwnerInput(user?.defaultGithubOwner || '');
    setRepoInput('');
    setBranchInput('main');
    setSonarProjectKey('');
    setSonarOrg('');
    setFeedback(null);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [intRes, repoRes, ghRes] = await Promise.all([
        apiRequest<IntegrationsState>('/api/integrations'),
        apiRequest<{ repositories: RepoRecord[] }>('/api/repositories'),
        apiRequest<{
          connected: boolean;
          defaultGithubOwner: string | null;
          repos: GitHubRepoOption[];
        }>('/api/github/repos').catch(() => ({
          connected: false,
          defaultGithubOwner: user?.defaultGithubOwner ?? null,
          repos: [],
        })),
      ]);

      setIntegrations(intRes);
      setRepos(repoRes.repositories);
      setGhRepos(ghRes.repos || []);

      if (repoRes.repositories[0]) {
        // Setting up goes on with the newest one; the page of all repositories shows its table
        if (mode === 'setup') editRepo(repoRes.repositories[0]);
      } else if (ghRes.repos?.[0]) {
        setOwnerInput(ghRes.repos[0].owner);
        setRepoInput(ghRes.repos[0].name);
        setBranchInput(ghRes.repos[0].defaultBranch || 'main');
      } else if (user?.defaultGithubOwner) {
        setOwnerInput(user.defaultGithubOwner);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your repositories could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [user?.defaultGithubOwner, mode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveGithubToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Asking GitHub…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/github-token', {
        method: 'POST',
        body: JSON.stringify({ token: ghPat }),
      });
      setGhPat('');
      await refreshSession();
      await loadData();
      setFeedback({ kind: 'ok', text: 'GitHub is connected.' });
      if (mode === 'setup') setWizardStep(2);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'GitHub check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveSonar = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Asking SonarQube…');
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/sonarqube', {
        method: 'POST',
        body: JSON.stringify({ token: sonarToken }),
      });
      setSonarToken('');
      await loadData();
      setFeedback({ kind: 'ok', text: 'SonarQube Cloud is connected.' });
      if (mode === 'setup') setWizardStep(3);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'SonarQube check failed.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSaveRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyMsg('Looking for the repository…');
    setFeedback(null);
    try {
      const choices = {
        githubOwner: ownerInput,
        githubName: repoInput,
        selectedBranch: branchInput,
      };
      await (editingId
        ? apiRequest(`/api/repositories/${editingId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              ...choices,
              sonarProjectKey: sonarProjectKey || null,
              sonarOrg: sonarOrg || null,
            }),
          })
        : apiRequest('/api/repositories', {
            method: 'POST',
            body: JSON.stringify({
              ...choices,
              defaultBranch: branchInput,
              sonarProjectKey: sonarProjectKey || undefined,
              sonarOrg: sonarOrg || undefined,
            }),
          }));
      closeForm();
      await loadData();
      setFeedback({ kind: 'ok', text: `${ownerInput}/${repoInput} is ${editingId ? 'saved' : 'connected'}.` });
      if (mode === 'setup') setWizardStep(4);
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save repository.' });
    } finally {
      setBusyMsg(null);
    }
  };

  const editingRepo = repos.find((r) => r.id === editingId);
  const setup = mode === 'setup';
  const steps = [
    { label: 'GitHub', done: Boolean(integrations?.github.connected) },
    { label: 'SonarQube Cloud', done: Boolean(integrations?.sonarqube.connected) },
    { label: 'Repository', done: repos.length > 0 },
    { label: 'Check', done: false },
  ];

  const github = (
    <section>
      <h2 className="font-title text-[22px] font-semibold">GitHub</h2>
      <p className="mt-1.5 max-w-[60ch] text-soft">
        {integrations?.github.connected
          ? `Connected as ${integrations.github.username}.`
          : 'Vigilante reads the code, pushes its fixes to branches of their own, and opens draft pull requests.'}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <a href="/api/auth/github" className={`btn ${integrations?.github.connected ? 'btn-quiet' : 'btn-gold'}`}>
          <Github className="h-[18px] w-[18px]" />
          {integrations?.github.connected ? 'Connect again' : 'Connect GitHub'}
        </a>
        {setup && integrations?.github.connected && (
          <button type="button" onClick={() => setWizardStep(2)} className="btn btn-gold">
            Continue
          </button>
        )}
      </div>
      <details className="mt-4">
        <summary className="text-soft hover:text-ink">Use an access token instead</summary>
        <form onSubmit={handleSaveGithubToken} className="mt-3 flex flex-wrap items-end gap-3">
          <Field className="min-w-[220px] flex-1" label="GitHub access token" type="password" value={ghPat} onChange={setGhPat} placeholder="github_pat_…" />
          <button type="submit" disabled={!ghPat.trim() || busy} className="btn btn-quiet">
            Save token
          </button>
        </form>
      </details>
    </section>
  );

  const sonar = (
    <section>
      <h2 className="font-title text-[22px] font-semibold">SonarQube Cloud</h2>
      <p className="mt-1.5 max-w-[60ch] text-soft">
        {integrations?.sonarqube.connected
          ? `Connected with the token that ends in ${integrations.sonarqube.last4}.`
          : 'It finds the issues, and checks that each fix really solves one.'}
      </p>
      <form onSubmit={handleSaveSonar} className="mt-4 flex flex-wrap items-end gap-3">
        <Field
          className="min-w-[220px] flex-1"
          label={integrations?.sonarqube.connected ? 'New token' : 'Token'}
          type="password"
          required={!integrations?.sonarqube.connected}
          value={sonarToken}
          onChange={setSonarToken}
        />
        <button type="submit" disabled={!sonarToken.trim() || busy} className={`btn ${integrations?.sonarqube.connected ? 'btn-quiet' : 'btn-gold'}`}>
          Save token
        </button>
        {setup && integrations?.sonarqube.connected && (
          <button type="button" onClick={() => setWizardStep(3)} className="btn btn-gold">
            Continue
          </button>
        )}
      </form>
    </section>
  );

  const repositoryForm = (
    <section aria-label={editingId ? 'Edit the repository' : 'Connect a repository'}>
      <h2 className="font-title text-[22px] font-semibold">{editingRepo ? editingRepo.fullName : 'Connect a repository'}</h2>
      <form onSubmit={handleSaveRepo} className="mt-4 space-y-5">
        {ghRepos.length > 0 && !editingId && (
          <div>
            <label htmlFor="gh-repo-picker" className="field-label">
              Your GitHub repositories
            </label>
            <select
              id="gh-repo-picker"
              value={ghRepos.some((r) => r.fullName === `${ownerInput}/${repoInput}`) ? `${ownerInput}/${repoInput}` : ''}
              onChange={(e) => {
                const picked = ghRepos.find((r) => r.fullName === e.target.value);
                if (!picked) return;
                setOwnerInput(picked.owner);
                setRepoInput(picked.name);
                setBranchInput(picked.defaultBranch || 'main');
                // Another repository has another SonarQube project
                setSonarProjectKey('');
              }}
              className="field"
            >
              <option value="">Choose one, or type its name below</option>
              {ghRepos.map((r) => (
                <option key={r.id} value={r.fullName}>
                  {r.fullName}
                  {r.private ? ' (private)' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="grid gap-5 sm:grid-cols-3">
          <Field label="Owner" required value={ownerInput} onChange={setOwnerInput} placeholder={user?.defaultGithubOwner || 'octocat'} />
          <Field label="Repository" required value={repoInput} onChange={setRepoInput} placeholder="my-service" />
          <Field label="Branch" required value={branchInput} onChange={setBranchInput} placeholder="main" hint="Pull requests go to this branch." />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="SonarQube project key"
            value={sonarProjectKey}
            onChange={setSonarProjectKey}
            placeholder={`${ownerInput || 'owner'}_${repoInput || 'repo'}`}
            hint="Leave it empty to use the usual one."
          />
          <Field label="SonarQube organization" value={sonarOrg} onChange={setSonarOrg} hint="Found for you if left empty." />
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={busy} className="btn btn-gold">
            {editingId ? 'Save changes' : 'Connect repository'}
          </button>
          {setup && repos.length > 0 && (
            <button type="button" onClick={() => setWizardStep(4)} className="btn btn-quiet">
              Continue
            </button>
          )}
          {!setup && repos.length > 0 && (
            <button type="button" onClick={closeForm} className="btn btn-quiet">
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );

  const messages = (feedback || busyMsg) && (
    <div className="mb-7">
      {busyMsg ? <Notice>{busyMsg}</Notice> : <Notice kind={feedback!.kind === 'ok' ? 'ok' : 'need'}>{feedback!.text}</Notice>}
    </div>
  );

  if (setup) {
    return (
      <div className="page page-narrow">
        <PageHead title="Set up Vigilante" text="Three connections, and then a check of what can be fixed." />
        <StatePanel loading={loading && !integrations} error={error} onRetry={() => void loadData()}>
          <ol className="mb-10 grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">
            {steps.map(({ label, done }, i) => (
              <li key={label}>
                <button
                  type="button"
                  aria-current={step === i + 1 ? 'step' : undefined}
                  onClick={() => setWizardStep(i + 1)}
                  className={`w-full border-t-[3px] pt-3 text-left font-medium ${step === i + 1 ? 'border-fill' : 'border-line text-soft hover:text-ink'}`}
                >
                  {i + 1}. {label}
                  {done && <Check aria-label="done" className="ml-2 inline h-4 w-4 text-gold" />}
                </button>
              </li>
            ))}
          </ol>
          {messages}
          {step === 1 && github}
          {step === 2 && sonar}
          {step === 3 && repositoryForm}
          {step === 4 && (
            <section>
              <h2 className="font-title text-[22px] font-semibold">Check the repository</h2>
              <p className="mt-1.5 max-w-[60ch] text-soft">
                Vigilante looks at its access, SonarQube, your server and the tests, and shows what it would fix. Nothing is changed.
              </p>
              <button
                type="button"
                onClick={() => (editingRepo ? navigate(`/prescan?repoId=${editingRepo.id}`) : setWizardStep(3))}
                className="btn btn-gold mt-5"
              >
                {editingRepo ? `Check ${editingRepo.fullName}` : 'Choose a repository first'}
              </button>
            </section>
          )}
        </StatePanel>
      </div>
    );
  }

  const formOpen = adding || editingId !== null || repos.length === 0;
  return (
    <div className="page">
      <PageHead title="Repositories" text="Vigilante works on the repositories you connect here, and on nothing else.">
        {repos.length > 0 && !formOpen && (
          <button type="button" onClick={addAnotherRepo} className="btn btn-gold">
            Connect another
          </button>
        )}
      </PageHead>
      <StatePanel loading={loading && !integrations} error={error} onRetry={() => void loadData()}>
        {messages}
        {repos.length > 0 && (
          <table className="table mb-12">
            <thead>
              <tr>
                <th scope="col">Repository</th>
                <th scope="col" className="wide-only">
                  Branch
                </th>
                <th scope="col" className="wide-only">
                  Rules
                </th>
                <td />
              </tr>
            </thead>
            <tbody>
              {repos.map((r) => (
                <tr key={r.id}>
                  <th scope="row">{r.fullName}</th>
                  <td className="wide-only">{r.selectedBranch}</td>
                  <td className="wide-only">{plural(r.allowedRules.length, 'rule')} allowed</td>
                  <td>
                    <span className="flex flex-wrap justify-end gap-x-6 gap-y-1">
                      <Link to={`/night-shifts/new?repoId=${r.id}`} className="link" aria-label={`Start a shift on ${r.fullName}`}>
                        Start
                      </Link>
                      <Link to={`/prescan?repoId=${r.id}`} className="link" aria-label={`Check ${r.fullName}`}>
                        Check
                      </Link>
                      <button type="button" onClick={() => editRepo(r)} className="link" aria-label={`Edit ${r.fullName}`}>
                        Edit
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {formOpen && <div className="arrive surface mb-14 max-w-[940px] px-7 pb-7 pt-6">{repositoryForm}</div>}
        <div className="grid gap-x-16 gap-y-12 lg:grid-cols-2">
          {github}
          {sonar}
        </div>
      </StatePanel>
    </div>
  );
};
