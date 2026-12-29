import React, { useId } from 'react';

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  label: React.ReactNode;
  hint?: React.ReactNode;
  onChange: (value: string) => void;
};

/** A labelled text box. */
export const Field: React.FC<InputProps> = ({ label, hint, onChange, className = '', ...input }) => {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <input
        id={id}
        type="text"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
        onChange={(e) => onChange(e.target.value)}
        className="field"
      />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-sm text-soft">
          {hint}
        </p>
      )}
    </div>
  );
};

/** One line that says how something went. */
export const Notice: React.FC<{ kind?: 'ok' | 'need'; children: React.ReactNode }> = ({ kind = 'ok', children }) => (
  <div
    role={kind === 'ok' ? 'status' : 'alert'}
    className={`arrive rounded border px-4 py-3 ${kind === 'ok' ? 'border-fill text-gold' : 'border-need text-need'}`}
  >
    {children}
  </div>
);
