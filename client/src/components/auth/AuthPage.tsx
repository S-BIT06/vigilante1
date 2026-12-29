import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Rise } from '../ui/Rise';
import { OwlLogo } from '../brand/OwlLogo';

/** Pages around signing in: the form on one side, the owl on the other. */
export const AuthPage: React.FC<{ title: string; text?: React.ReactNode; children: React.ReactNode }> = ({ title, text, children }) => (
  <div className="page grid items-center gap-x-20 lg:grid-cols-[minmax(0,520px)_1fr]">
    <div>
      <h1 className="page-title">
        <Rise text={title} />
      </h1>
      {text && <p className="mt-3 text-[17px] text-soft">{text}</p>}
      <div className="mt-8">{children}</div>
    </div>
    <OwlLogo part="wings" className="mx-auto hidden w-full max-w-[460px] lg:block" />
  </div>
);

/** A password box whose content can be shown. */
export const PasswordField: React.FC<{
  id: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  value: string;
  onChange: (value: string) => void;
}> = ({ id, label, autoComplete, value, onChange }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          required
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="field !pr-12"
        />
        <button
          type="button"
          aria-label={visible ? 'Hide password' : 'Show password'}
          onClick={() => setVisible(!visible)}
          className="absolute inset-y-0 right-0 grid w-11 place-items-center text-soft hover:text-ink"
        >
          {visible ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
        </button>
      </div>
    </div>
  );
};

export const Or: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="my-6 flex items-center gap-4 text-soft">
    <span className="h-px flex-1 bg-line" />
    {children}
    <span className="h-px flex-1 bg-line" />
  </div>
);
