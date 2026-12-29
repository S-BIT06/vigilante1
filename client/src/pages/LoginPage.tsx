import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { AuthPage, Or, PasswordField } from '../components/auth/AuthPage';
import { Field, Notice } from '../components/ui/Field';
import { OAuthButtons, formatOAuthErrorMessage } from '../components/auth/OAuthButtons';

export const LoginPage: React.FC = () => {
  const { refreshSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const oauthError = searchParams.get('error');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
    <AuthPage title="Log in">
      <OAuthButtons mode="login" initialErrorCode={oauthError} onConfigNotice={setError} />
      <Or>or with your email</Or>
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && <Notice kind="need">{error}</Notice>}
        <Field label="Email" type="email" required autoComplete="email" value={email} onChange={setEmail} />
        <PasswordField id="login-password" label="Password" autoComplete="current-password" value={password} onChange={setPassword} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} className="check" />
            Keep me logged in
          </label>
          <Link to="/forgot-password" className="link">
            Forgot your password?
          </Link>
        </div>
        <button type="submit" disabled={submitting} className="btn btn-gold w-full">
          {submitting ? 'Logging in…' : 'Log in'}
        </button>
      </form>
      <p className="mt-7 text-soft">
        No account yet?{' '}
        <Link to="/signup" className="link">
          Create one
        </Link>
      </p>
    </AuthPage>
  );
};
