import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AuthPage, PasswordField } from '../components/auth/AuthPage';
import { Field, Notice } from '../components/ui/Field';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

export const VerifyEmailPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('Checking your link…');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('This link is not complete. Open it again from the email.');
      return;
    }
    apiRequest<{ message: string }>(`/api/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then((res) => {
        setStatus('ok');
        setMessage(res.message);
      })
      .catch((err) => {
        setStatus('error');
        setMessage(err instanceof Error ? err.message : 'Your email address could not be confirmed.');
      });
  }, [token]);

  return (
    <AuthPage title="Confirm your email">
      {status === 'loading' ? <p className="text-soft">{message}</p> : <Notice kind={status === 'ok' ? 'ok' : 'need'}>{message}</Notice>}
      <Link to="/login" className="btn btn-gold mt-6">
        Go to log in
      </Link>
    </AuthPage>
  );
};

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSent(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The link could not be sent.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthPage title="Reset your password" text="You get a link by email. It works once.">
      {sent ? (
        <Notice>{sent}</Notice>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {error && <Notice kind="need">{error}</Notice>}
          <Field label="Email" type="email" required autoComplete="email" value={email} onChange={setEmail} />
          <button type="submit" disabled={submitting} className="btn btn-gold w-full">
            {submitting ? 'Sending…' : 'Send me the link'}
          </button>
        </form>
      )}
    </AuthPage>
  );
};

export const ResetPasswordPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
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
      setError(err instanceof Error ? err.message : 'The password could not be changed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <AuthPage title="Your password is changed" text="You are logged out everywhere else.">
        <Link to="/login" className="btn btn-gold">
          Log in
        </Link>
      </AuthPage>
    );
  }
  return (
    <AuthPage title="Choose a new password">
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && <Notice kind="need">{error}</Notice>}
        <PasswordField id="reset-password" label="New password" autoComplete="new-password" value={password} onChange={setPassword} />
        <OwlPasswordMeter password={password} />
        <button type="submit" disabled={submitting || !strength.submittable} className="btn btn-gold w-full">
          {submitting ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </AuthPage>
  );
};
