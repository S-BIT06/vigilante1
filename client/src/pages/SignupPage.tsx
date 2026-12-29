import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { OAuthButtons } from '../components/auth/OAuthButtons';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

export const SignupPage: React.FC = () => {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const strength = evaluatePasswordStrength(password, [email, displayName]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!strength.submittable) {
      setError('Please choose a stronger password before continuing.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ email, password, displayName: displayName || undefined }),
      });
      setSuccessMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl px-4 py-6 sm:px-6">
      <div className="surface p-5 sm:p-6">
        <h1 className="page-title">
          Create Account
        </h1>
        <p className="mb-4 mt-1.5 text-xs text-soft">
          Continue with GitHub or Google OAuth, or register directly with a Gmail address.
        </p>

        <OAuthButtons mode="signup" onConfigNotice={(msg) => setError(msg)} />

        <div className="my-4 flex items-center gap-3">
          <div className="h-px flex-1 bg-line" />
          <span className="tabular-nums text-xs text-soft">
            Or Gmail signup
          </span>
          <div className="h-px flex-1 bg-line" />
        </div>

        {successMsg ? (
          <div role="status" className="rounded border border-fill/50 bg-fill/10 p-4 text-sm text-ink">
            <p className="font-semibold text-gold">Verification link dispatched</p>
            <p className="mt-1 text-xs text-soft">{successMsg}</p>
            <Link
              to="/login"
              className="mt-3 inline-block tabular-nums text-xs text-gold underline"
            >
              Return to Log in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <div role="alert" className="rounded border border-need/50 bg-need/10 px-4 py-2.5 text-xs text-need">
                {error}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="signup-name" className="block tabular-nums text-xs text-soft">
                  Name (optional)
                </label>
                <input
                  id="signup-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="rounded mt-1 w-full border border-line bg-page px-3 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="signup-email" className="block tabular-nums text-xs text-soft">
                  Gmail Address
                </label>
                <input
                  id="signup-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@gmail.com"
                  className="rounded mt-1 w-full border border-line bg-page px-3 py-2 text-sm text-ink focus:border-fill focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="signup-password" className="block tabular-nums text-xs text-soft">
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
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

            <OwlPasswordMeter password={password} userInputs={[email, displayName]} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="btn btn-gold w-full"
            >
              {submitting ? 'Creating account…' : 'Create account'}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-soft">
          Already registered?{' '}
          <Link to="/login" className="text-gold hover:text-ink">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
};
