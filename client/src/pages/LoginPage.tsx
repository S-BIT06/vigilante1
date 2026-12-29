import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { OAuthButtons, formatOAuthErrorMessage } from '../components/auth/OAuthButtons';

export const LoginPage: React.FC = () => {
  const { refreshSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const oauthError = searchParams.get('error');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(formatOAuthErrorMessage(oauthError));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, rememberMe }),
      });
      await refreshSession();
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <div className="surface p-6 sm:p-8">
        <h1 className="page-title">
          Log In
        </h1>

        <OAuthButtons
          mode="login"
          initialErrorCode={oauthError}
          onConfigNotice={(msg) => setError(msg)}
        />

        <div className="my-6 flex items-center gap-3">
          <div className="h-px flex-1 bg-line" />
          <span className="tabular-nums text-xs text-soft">
            Or Email
          </span>
          <div className="h-px flex-1 bg-line" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="rounded border border-need/50 bg-need/10 px-4 py-3 text-xs text-need">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="block tabular-nums text-xs text-soft">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2.5 text-sm text-ink focus:border-fill focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block tabular-nums text-xs text-soft">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded w-full border border-line bg-page px-3.5 py-2.5 pr-10 text-sm text-ink focus:border-fill focus:outline-none"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-soft hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs">
            <label className="flex items-center gap-2 text-soft">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="accent-fill"
              />
              Remember me
            </label>
            <Link to="/forgot-password" className="text-gold hover:text-ink">
              Forgot password?
            </Link>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn btn-gold w-full"
          >
            {submitting ? 'Signing in…' : 'Log in'}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-soft">
          Need an account?{' '}
          <Link to="/signup" className="text-gold hover:text-ink">
            Get started
          </Link>
        </p>
      </div>
    </div>
  );
};
