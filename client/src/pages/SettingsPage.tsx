import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, KeyRound, Lock, Shield, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { evaluatePasswordStrength } from '../lib/passwordStrength';
import { StatePanel } from '../components/ui/StatePanel';

interface PreferencesRecord {
  emailNightFinished: boolean;
  emailNeedsYou: boolean;
  emailBudgetReached: boolean;
}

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
  const [notice, setNotice] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ preferences: PreferencesRecord }>('/api/settings/preferences');
      setPrefs(res.preferences);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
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
      setNotice('Profile and notifications saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences.');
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
          ? 'Developer mode enabled.'
          : 'Developer mode disabled.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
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
      setNotice('Password updated cleanly.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed.');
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
      setNotice(`Revoked ${kind} credentials.`);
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

  return (
    <div className="page page-narrow">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title">
            Settings
          </h1>
        </div>
        <button
          type="button"
          onClick={handleReplayGuidedTour}
          className="btn btn-quiet"
        >
          <Sparkles className="h-3.5 w-3.5 text-gold" /> Replay guided tour
        </button>
      </div>

      {notice && (
        <div role="status" className="rounded mb-5 border border-fill/40 bg-fill/10 px-4 py-3 text-xs text-gold">
          {notice}
        </div>
      )}

      <StatePanel loading={loading} error={error} onRetry={loadSettings}>
        {prefs && (
          <div className="space-y-6">
            {/* Profile, Email Notifications & Schedule */}
            <form onSubmit={handleSavePreferences} className="surface space-y-6 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="set-name" className="block tabular-nums text-xs text-soft">
                    Display Name
                  </label>
                  <input
                    id="set-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="set-gh-owner" className="block tabular-nums text-xs text-soft">
                    Default GitHub Owner (Editable)
                  </label>
                  <input
                    id="set-gh-owner"
                    type="text"
                    value={defaultOwner}
                    onChange={(e) => setDefaultOwner(e.target.value)}
                    placeholder="your-github-username"
                    className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                </div>
              </div>

              <div className="border-t border-line pt-5">
                <div className="flex items-center gap-2 text-gold">
                  <Bell className="h-4 w-4" />
                  <h2 className="font-title text-sm font-semibold text-ink">
                    Email Notifications
                  </h2>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3 text-xs">
                  <label className="rounded flex items-center gap-2 border border-line bg-page p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailNightFinished}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailNightFinished: e.target.checked })
                      }
                      className="accent-fill"
                    />
                    Night finished
                  </label>
                  <label className="rounded flex items-center gap-2 border border-line bg-page p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailNeedsYou}
                      onChange={(e) => setPrefs({ ...prefs, emailNeedsYou: e.target.checked })}
                      className="accent-fill"
                    />
                    Needs you
                  </label>
                  <label className="rounded flex items-center gap-2 border border-line bg-page p-3">
                    <input
                      type="checkbox"
                      checked={prefs.emailBudgetReached}
                      onChange={(e) =>
                        setPrefs({ ...prefs, emailBudgetReached: e.target.checked })
                      }
                      className="accent-fill"
                    />
                    Budget reached
                  </label>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="btn btn-gold"
                >
                  Save preferences
                </button>
              </div>
            </form>

            {/* Connected Accounts & Policy */}
            <section className="surface p-6">
              <div className="flex items-center gap-2 text-gold">
                <Shield className="h-4 w-4" />
                <h2 className="font-title text-base font-semibold text-ink">
                  Connected Accounts &amp; Repository Policy
                </h2>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="surface flex items-center justify-between p-3 text-xs">
                  <div>
                    <div className="tabular-nums text-xs text-soft">
                      GitHub OAuth
                    </div>
                    <div className="mt-0.5 text-ink">
                      {user?.githubUsername ? `@${user.githubUsername}` : 'Not linked'}
                    </div>
                  </div>
                  <a
                    href="/api/auth/github"
                    className="btn btn-quiet"
                  >
                    {user?.githubUsername ? 'Relink' : 'Connect'}
                  </a>
                </div>

                <div className="surface flex items-center justify-between p-3 text-xs">
                  <div>
                    <div className="tabular-nums text-xs text-soft">
                      Google OAuth
                    </div>
                    <div className="mt-0.5 text-ink">
                      {user?.googleConnected ? user.email || 'Connected' : 'Not linked'}
                    </div>
                  </div>
                  <a
                    href="/api/auth/google"
                    className="btn btn-quiet"
                  >
                    {user?.googleConnected ? 'Relink' : 'Connect'}
                  </a>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-3">
                <Link
                  to="/repositories"
                  className="btn btn-quiet"
                >
                  Edit Repo &amp; Reconnect Accounts
                </Link>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('github')}
                  className="rounded border border-need/50 px-3 py-2 text-xs text-need"
                >
                  Revoke GitHub Token
                </button>
                <button
                  type="button"
                  onClick={() => handleRevokeIntegration('sonarqube')}
                  className="rounded border border-need/50 px-3 py-2 text-xs text-need"
                >
                  Revoke SonarQube Token
                </button>
              </div>
            </section>

            {/* Developer Mode Gate */}
            <section className="surface p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-gold">
                  <Lock className="h-4 w-4" />
                  <h2 className="font-title text-base font-semibold text-ink">
                    Developer Mode
                  </h2>
                </div>
                <span className="tabular-nums text-xs text-gold">
                  {user?.developerModeEnabled ? 'UNLOCKED' : 'OFF BY DEFAULT'}
                </span>
              </div>
              <form onSubmit={handleUnlockDeveloperMode} className="mt-4 flex flex-col gap-3 sm:flex-row">
                {!user?.developerModeEnabled &&
                  (user?.hasPassword ? (
                    <input
                      type="password"
                      required
                      value={devPassword}
                      onChange={(e) => setDevPassword(e.target.value)}
                      placeholder="Re-enter password to enable Developer Mode"
                      className="rounded flex-1 border border-line bg-page px-3.5 py-2 text-xs text-ink"
                    />
                  ) : user?.githubUsername ? (
                    <input
                      type="text"
                      required
                      value={devGithubHandle}
                      onChange={(e) => setDevGithubHandle(e.target.value)}
                      placeholder={`Confirm GitHub handle (@${user.githubUsername})`}
                      className="rounded flex-1 border border-line bg-page px-3.5 py-2 text-xs text-ink"
                    />
                  ) : (
                    <input
                      type="email"
                      required
                      value={devEmailConfirm}
                      onChange={(e) => setDevEmailConfirm(e.target.value)}
                      placeholder={`Confirm signed-in email (${user?.email || ''})`}
                      className="rounded flex-1 border border-line bg-page px-3.5 py-2 text-xs text-ink"
                    />
                  ))}
                <button
                  type="submit"
                  className="btn btn-gold"
                >
                  {user?.developerModeEnabled ? 'Disable Developer Mode' : 'Unlock Developer Mode'}
                </button>
              </form>
            </section>

            {/* Change Password (with OwlPasswordMeter) */}
            <section className="surface p-6">
              <div className="flex items-center gap-2 text-gold">
                <KeyRound className="h-4 w-4" />
                <h2 className="font-title text-base font-semibold text-ink">
                  {user?.hasPassword ? 'Change Password' : 'Set Local Password'}
                </h2>
              </div>
              <form onSubmit={handleChangePassword} className="mt-4 space-y-4">
                {user?.hasPassword && (
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    className="rounded w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                  />
                )}
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password"
                  className="rounded w-full border border-line bg-page px-3.5 py-2 text-sm text-ink"
                />
                <OwlPasswordMeter
                  password={newPassword}
                  userInputs={[user?.email || '', user?.displayName || '']}
                />
                <button
                  type="submit"
                  disabled={!pwdStrength.submittable}
                  className="btn btn-gold"
                >
                  Update password
                </button>
              </form>
            </section>

            {/* Session & Account Deletion */}
            <section className="surface border-need/40 p-6">
              <h2 className="font-title text-sm font-semibold text-need">
                Session &amp; Account Termination
              </h2>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    await logoutAll();
                    navigate('/');
                  }}
                  className="btn btn-quiet"
                >
                  Log out of all devices
                </button>
                <button
                  type="button"
                  onClick={handleDeleteAccount}
                  className="rounded border border-need bg-need/15 px-4 py-2 text-xs font-semibold text-need"
                >
                  Delete account &amp; data
                </button>
              </div>
            </section>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
