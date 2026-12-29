import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { OwlPasswordMeter } from '../components/brand/OwlPasswordMeter';
import { AuthPage, Or, PasswordField } from '../components/auth/AuthPage';
import { Field, Notice } from '../components/ui/Field';
import { OAuthButtons } from '../components/auth/OAuthButtons';
import { apiRequest } from '../lib/api';
import { evaluatePasswordStrength } from '../lib/passwordStrength';

export const SignupPage: React.FC = () => {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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
    <AuthPage title="Create your account">
      {successMsg ? (
        <>
          <Notice>{successMsg}</Notice>
          <Link to="/login" className="btn btn-gold mt-6">
            Go to log in
          </Link>
        </>
      ) : (
        <>
          <OAuthButtons mode="signup" onConfigNotice={setError} />
          <Or>or with your email</Or>
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && <Notice kind="need">{error}</Notice>}
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Name (optional)" autoComplete="name" value={displayName} onChange={setDisplayName} />
              <Field label="Gmail address" type="email" required autoComplete="email" value={email} onChange={setEmail} placeholder="you@gmail.com" />
            </div>
            <PasswordField id="signup-password" label="Password" autoComplete="new-password" value={password} onChange={setPassword} />
            <OwlPasswordMeter password={password} userInputs={[email, displayName]} />
            <button type="submit" disabled={submitting || !strength.submittable} className="btn btn-gold w-full">
              {submitting ? 'Creating your account…' : 'Create account'}
            </button>
          </form>
        </>
      )}
      <p className="mt-7 text-soft">
        Already have an account?{' '}
        <Link to="/login" className="link">
          Log in
        </Link>
      </p>
    </AuthPage>
  );
};
