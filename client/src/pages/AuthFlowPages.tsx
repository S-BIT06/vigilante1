import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

export const VerifyEmailPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('Verifying your one-time token…');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Missing verification token.');
      return;
    }
    apiRequest<{ message: string }>(`/api/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then((res) => {
        setStatus('ok');
        setMessage(res.message);
      })
      .catch((err) => {
        setStatus('error');
        setMessage(err instanceof Error ? err.message : 'Verification failed.');
      });
  }, [token]);

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="surface p-8 text-center">
        <h1 className="page-title">
          Email Verification
        </h1>
        <p
          className={`mt-4 text-sm ${
            status === 'ok'
              ? 'text-gold'
              : status === 'error'
              ? 'text-need'
              : 'text-soft'
          }`}
        >
          {message}
        </p>
        <Link
          to="/login"
          className="btn btn-gold mt-6"
        >
          Continue to Log in
        </Link>
      </div>
    </div>
  );
};

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSent(res.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="surface p-8">
        <h1 className="page-title">
          Reset Password
        </h1>
        <p className="mt-2 text-sm text-soft">
          Enter your email to receive an expiring single-use reset link.
        </p>
        {sent ? (
          <div className="rounded mt-5 border border-line bg-page p-4 text-sm text-ink">
            {sent}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label htmlFor="forgot-email" className="block tabular-nums text-xs text-soft">
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="rounded mt-1.5 w-full border border-line bg-page px-3.5 py-2.5 text-sm text-ink focus:border-fill focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-gold w-full"
            >
              {submitting ? 'Sending…' : 'Send reset link'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export const ResetPasswordPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const strength = evaluatePasswordStrength(password);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!strength.submittable) return;
    setError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <div className="surface p-6 sm:p-8">
        <h1 className="page-title">
          Choose New Password
        </h1>

        {done ? (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-gold">Password updated and active sessions cleared.</p>
            <Link
              to="/login"
              className="btn btn-gold"
            >
              Log in with new password
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {error && (
              <div role="alert" className="rounded border border-need/50 bg-need/10 px-4 py-3 text-xs text-need">
                {error}
              </div>
            )}
            <div>
              <label htmlFor="reset-password" className="block tabular-nums text-xs text-soft">
                New Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="rounded w-full border border-line bg-page px-3.5 py-2.5 pr-10 text-sm text-ink focus:border-fill focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-soft"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <OwlPasswordMeter password={password} />

            <button
              type="submit"
              disabled={submitting || !strength.submittable}
              className="btn btn-gold w-full"
            >
              {submitting ? 'Updating…' : 'Update password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
