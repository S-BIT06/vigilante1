import React, { useEffect, useState } from 'react';
import { Github } from 'lucide-react';
import { apiRequest } from '../../lib/api';

interface ProvidersResponse {
  github: { enabled: boolean; callbackUrl: string };
  google: { enabled: boolean; callbackUrl: string };
}

const GoogleGlyph: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
    <path d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z" />
  </svg>
);

export function formatOAuthErrorMessage(code: string | null): string | null {
  switch (code) {
    case 'github_not_configured':
      return 'Logging in with GitHub is not set up on your server yet.';
    case 'google_not_configured':
      return 'Logging in with Google is not set up on your server yet.';
    case 'github_denied':
      return 'You cancelled on GitHub, so you are not logged in.';
    case 'google_denied':
      return 'You cancelled on Google, so you are not logged in.';
    case 'github_state_invalid':
    case 'google_state_invalid':
      return 'That took too long. Please log in again.';
    case 'github_email_in_use':
      return 'An account with this email already exists. Log in to it, then connect GitHub in Settings.';
    case 'github_already_linked':
      return 'This GitHub account is already connected to another Vigilante account.';
    case 'github_oauth_failed':
      return 'GitHub did not accept the login. Check its client keys and callback address on your server.';
    case 'google_oauth_failed':
      return 'Google did not accept the login. Check its client keys and callback address on your server.';
    default:
      return code ? 'The login did not work. Please try again.' : null;
  }
}

export const OAuthButtons: React.FC<{
  mode: 'login' | 'signup';
  initialErrorCode?: string | null;
  onConfigNotice?: (msg: string) => void;
}> = ({ mode, initialErrorCode = null, onConfigNotice }) => {
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [setupHint, setSetupHint] = useState<string | null>(
    initialErrorCode === 'github_not_configured' || initialErrorCode === 'google_not_configured'
      ? initialErrorCode
      : null,
  );

  useEffect(() => {
    let active = true;
    apiRequest<ProvidersResponse>('/api/auth/providers')
      .then((res) => {
        if (active) setProviders(res);
      })
      .catch(() => {
        // Ignore offline/test environment fetches cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (
      initialErrorCode === 'github_not_configured' ||
      initialErrorCode === 'google_not_configured'
    ) {
      setSetupHint(initialErrorCode);
    }
  }, [initialErrorCode]);

  const actionVerb = mode === 'login' ? 'Log in' : 'Continue';

  const handleUnconfiguredClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    provider: 'github' | 'google',
  ) => {
    if (providers && !providers[provider].enabled) {
      e.preventDefault();
      const code = provider === 'github' ? 'github_not_configured' : 'google_not_configured';
      setSetupHint(code);
      onConfigNotice?.(formatOAuthErrorMessage(code)!);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-2.5 sm:grid-cols-2">
        <a
          href="/api/auth/github"
          onClick={(e) => handleUnconfiguredClick(e, 'github')}
          className="btn btn-quiet w-full"
        >
          <Github className="h-4 w-4" />
          <span>{actionVerb} with GitHub</span>
        </a>

        <a
          href="/api/auth/google"
          onClick={(e) => handleUnconfiguredClick(e, 'google')}
          className="btn btn-quiet w-full"
        >
          <GoogleGlyph className="h-4 w-4" />
          <span>{actionVerb} with Google</span>
        </a>
      </div>

      {setupHint && (
        <div role="status" className="rounded border border-line p-4 text-soft">
          <p className="font-semibold text-ink">{setupHint === 'github_not_configured' ? 'GitHub' : 'Google'} is not set up on your server yet</p>
          <p className="mt-1">
            Add{' '}
            <code className="text-ink">
              {setupHint === 'github_not_configured' ? 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET'}
            </code>{' '}
            to its settings file, and register this address with them:
          </p>
          <code className="mt-2 block break-all text-gold">
            {setupHint === 'github_not_configured'
              ? providers?.github.callbackUrl || 'http://localhost:3001/api/auth/github/callback'
              : providers?.google.callbackUrl || 'http://localhost:3001/api/auth/google/callback'}
          </code>
        </div>
      )}
    </div>
  );
};
