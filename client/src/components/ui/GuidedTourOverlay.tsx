import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { Rise } from './Rise';

const STEPS = [
  { title: 'Connect a repository', body: 'Under Repositories you link GitHub and SonarQube Cloud, and choose the code that Vigilante works on. You can connect more later.' },
  { title: 'Check it before bed', body: 'The check shows which files can be fixed, and whether anything is in the way. It changes nothing.' },
  { title: 'Start a shift and switch off', body: 'The work happens on your server. You can close the page and turn off your PC as soon as the shift has started.' },
  { title: 'Review in the morning', body: 'Each fixed file waits as a small draft pull request. Read it, and merge the ones you like on GitHub.' },
];

export const GuidedTourOverlay: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [at, setAt] = useState(0);
  const last = at === STEPS.length - 1;

  const finish = async () => {
    // Not saved means that the tour shows again next time, which does no harm
    await apiRequest('/api/settings/tour-complete', { method: 'POST', body: '{}' }).catch(() => undefined);
    onClose();
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void finish();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div role="dialog" aria-modal="true" aria-label="A short tour" className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-page/85 p-5">
      <div className="arrive surface w-full max-w-[600px] !border-line p-7 sm:p-10">
        <div className="flex gap-2" aria-hidden="true">
          {STEPS.map(({ title }, i) => (
            <span key={title} className={`h-[3px] flex-1 transition-colors duration-500 ${i <= at ? 'bg-fill' : 'bg-line'}`} />
          ))}
        </div>
        <h2 className="font-wide mt-7 text-[32px] leading-tight">
          <Rise text={STEPS[at].title} />
        </h2>
        <p className="mt-3 min-h-[5.2em] text-[17px] text-soft">{STEPS[at].body}</p>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          <button type="button" autoFocus onClick={() => (last ? void finish() : setAt(at + 1))} className="btn btn-gold">
            {last ? 'Finish' : 'Next'}
          </button>
          {at > 0 && (
            <button type="button" onClick={() => setAt(at - 1)} className="btn btn-quiet">
              Back
            </button>
          )}
          {!last && (
            <button type="button" onClick={() => void finish()} className="link ml-auto">
              Skip the tour
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
