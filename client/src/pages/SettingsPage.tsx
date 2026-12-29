import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { evaluatePasswordStrength } from '../lib/passwordStrength';
import { PasswordField } from '../components/auth/AuthPage';
import { Field, Notice } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';

interface PreferencesRecord {
  emailNightFinished: boolean;
  emailNeedsYou: boolean;
  emailBudgetReached: boolean;
}

const KEYS = { github: 'GitHub', sonarqube: 'SonarQube', llm: 'model' };
const EMAILS = [
  ['emailNightFinished', 'A shift is finished'],
  ['emailNeedsYou', 'A file needs me'],
  ['emailBudgetReached', 'The model cost reached its limit'],
] as const;

export const SettingsPage: React.FC<{ onReplayTour: () => void }> = ({ onReplayTour }) => {
  const { user, refreshSession, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [prefs, setPrefs] = useState<PreferencesRecord | null>(null);
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [defaultOwner, setDefaultOwner] = useState(user?.defaultGithubOwner || '');
  const [devPassword, setDevPassword] = useState('');
  const [devGithubHandle, setDevGithubHandle] = useState('');
  const [devEmailConfirm, setDevEmailConfirm] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<{ preferences: PreferencesRecord }>('/api/settings/preferences');
      setPrefs(res.preferences);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Your settings could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefs) return;
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/settings/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          ...prefs,
          displayName,
          defaultGithubOwner: defaultOwner,
        }),
      });
      await refreshSession();
      setNotice('Saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Your settings could not be saved.');
    }
  };

  const handleUnlockDeveloperMode = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/developer-mode/unlock', {
        method: 'POST',
        body: JSON.stringify({
          enable: !user?.developerModeEnabled,
          password: devPassword || undefined,
          githubUsernameConfirm: devGithubHandle || undefined,
          emailConfirm: devEmailConfirm || undefined,
        }),
      });
      setDevPassword('');
      setDevGithubHandle('');
      setDevEmailConfirm('');
      await refreshSession();
      setNotice(
        !user?.developerModeEnabled
          ? 'Developer mode is on.'
          : 'Developer mode is off.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That could not be confirmed.');
    }
  };

  const pwdStrength = evaluatePasswordStrength(newPassword);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pwdStrength.submittable) return;
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: currentPassword || 'oauth-setup',
          newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      await refreshSession();
      setNotice('Your password is changed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The password could not be changed.');
    }
  };

  const handleReplayGuidedTour = async () => {
    await apiRequest('/api/settings/tour-reset', { method: 'POST', body: '{}' });
    await refreshSession();
    onReplayTour();
  };

  const handleRevokeIntegration = async (kind: 'github' | 'sonarqube' | 'llm') => {
    setNotice(null);
    setError(null);
    try {
      await apiRequest(`/api/integrations/${kind}`, { method: 'DELETE' });
      setNotice(`The ${KEYS[kind]} key is removed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The key could not be removed.');
    }
  };

  const handleDeleteAccount = async () => {
    if (!window.confirm('Delete your Vigilante account and permanently erase all data?')) return;
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/auth/account', { method: 'DELETE' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The account could not be deleted.');
      return;
    }
    await refreshSession();
    navigate('/');
  };

  const developerCheck = user?.hasPassword
    ? { label: 'Your password', type: 'password', value: devPassword, onChange: setDevPassword }
    : user?.githubUsername
      ? { label: `Type your GitHub name, ${user.githubUsername}`, type: 'text', value: devGithubHandle, onChange: setDevGithubHandle }
      : { label: `Type your email, ${user?.email ?? ''}`, type: 'email', value: devEmailConfirm, onChange: setDevEmailConfirm };

  return (
    <div className="page page-narrow">
      <PageHead title="Settings">
        <button type="button" onClick={() => void handleReplayGuidedTour()} className="btn btn-quiet">
          Take the tour again
        </button>
      </PageHead>

      {(notice || error) && (
        <div className="sticky top-20 z-20 mb-8 rounded bg-page">
          <Notice kind={error ? 'need' : 'ok'}>{error ?? notice}</Notice>
        </div>
      )}

      <StatePanel loading={loading} error={loadError} onRetry={loadSettings}>
        {prefs && (
          <div className="[&>*]:border-b [&>*]:border-line [&>*]:py-10 [&>*:first-child]:pt-0 [&>*:last-child]:border-0">
            <form onSubmit={handleSavePreferences}>
              <h2 className="font-title text-[22px] font-semibold">You</h2>
              <div className="mt-4 grid gap-5 sm:grid-cols-2">
                <Field label="Name" value={displayName} onChange={setDisplayName} />
                <Field label="Usual GitHub owner" value={defaultOwner} onChange={setDefaultOwner} hint="Filled in for you when you connect a repository." />
              </div>
              <fieldset className="mt-7">
                <legend className="font-semibold">Send me an email when</legend>
                <div className="mt-3 space-y-2.5">
                  {EMAILS.map(([key, label]) => (
                    <label key={key} className="flex cursor-pointer items-start gap-3">
                      <input type="checkbox" checked={prefs[key]} onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })} className="check" />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <button type="submit" className="btn btn-gold mt-7">
                Save
              </button>
            </form>

            <section>
              <h2 className="font-title text-[22px] font-semibold">Accounts and keys</h2>
              <ul className="mt-3">
                {[
                  { name: 'GitHub', value: user?.githubUsername, to: '/api/auth/github' },
                  { name: 'Google', value: user?.googleConnected ? user.email || 'Connected' : null, to: '/api/auth/google' },
                ].map(({ name, value, to }) => (
                  <li key={name} className="flex items-center justify-between gap-4 py-2.5">
                    <span className="min-w-0">
                      <span className="block font-semibold">{name}</span>
                      <span className="block truncate text-soft">{value ?? 'Not connected'}</span>
                    </span>
                    <a href={to} className="btn btn-quiet" aria-label={`${value ? 'Connect again' : 'Connect'}: ${name}`}>
                      {value ? 'Connect again' : 'Connect'}
                    </a>
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap gap-3">
                <Link to="/repositories" className="btn btn-quiet">
                  Go to your repositories
                </Link>
                <button type="button" onClick={() => void handleRevokeIntegration('github')} className="btn btn-need">
                  Remove the GitHub key
                </button>
                <button type="button" onClick={() => void handleRevokeIntegration('sonarqube')} className="btn btn-need">
                  Remove the SonarQube key
                </button>
              </div>
            </section>

            <form onSubmit={handleChangePassword} className="space-y-5">
              <h2 className="font-title text-[22px] font-semibold">{user?.hasPassword ? 'Change your password' : 'Set a password'}</h2>
              <div className="grid gap-5 sm:grid-cols-2">
                {user?.hasPassword && (
                  <PasswordField id="current-password" label="Current password" autoComplete="current-password" value={currentPassword} onChange={setCurrentPassword} />
                )}
                <PasswordField id="new-password" label="New password" autoComplete="new-password" value={newPassword} onChange={setNewPassword} />
              </div>
              {newPassword && <OwlPasswordMeter password={newPassword} userInputs={[user?.email || '', user?.displayName || '']} />}
              <button type="submit" disabled={!pwdStrength.submittable} className="btn btn-gold">
                {user?.hasPassword ? 'Change password' : 'Set password'}
              </button>
            </form>

            <section>
              <h2 className="font-title text-[22px] font-semibold">Developer mode</h2>
              <p className="mt-1.5 text-soft">
                {user?.developerModeEnabled ? 'It is on.' : 'It is off. It lets you try other models and see how well each rule works.'}
              </p>
              <form onSubmit={handleUnlockDeveloperMode} className="mt-4 flex flex-wrap items-end gap-3">
                {!user?.developerModeEnabled && <Field className="min-w-[220px] flex-1" required {...developerCheck} />}
                <button type="submit" className="btn btn-quiet">
                  {user?.developerModeEnabled ? 'Turn it off' : 'Turn it on'}
                </button>
              </form>
            </section>

            <section>
              <h2 className="font-title text-[22px] font-semibold">Leave</h2>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await logoutAll();
                    navigate('/');
                  }}
                  className="btn btn-quiet"
                >
                  Log out on all devices
                </button>
                <button type="button" onClick={() => void handleDeleteAccount()} className="btn btn-need">
                  Delete account and data
                </button>
              </div>
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
