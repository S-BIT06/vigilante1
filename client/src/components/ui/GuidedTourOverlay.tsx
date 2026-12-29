import React, { useState } from 'react';
import { apiRequest } from '../../lib/api';

const TOUR_STEPS = [
  {
    title: '1. Connect & Default Repository',
    body: 'If you signed in with GitHub, Vigilante defaults your target repository to your GitHub account. You can change the owner, repo, or branch anytime in Setup or Repositories.',
  },
  {
    title: '2. Pre-Scan Before Sleep',
    body: 'Run the 7-point Pre-scan to verify tests, SonarQube token, model quota, and exact safe issues before starting.',
  },
  {
    title: '3. Start Night Shift & Close Laptop',
    body: 'All state runs on the server. Close your tab safely—Omega & Tirion fix at most 1 file per task and stop after at most 2 attempts.',
  },
  {
    title: '4. Morning Handoff & Human Approval',
    body: 'Review failures/skips first in Morning Reports, inspect diffs and triple-gate checks, and merge pull requests yourself on GitHub.',
  },
];

export const GuidedTourOverlay: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [stepIdx, setStepIdx] = useState(0);
  const current = TOUR_STEPS[stepIdx];

  const completeAndClose = async () => {
    try {
      await apiRequest('/api/settings/tour-complete', { method: 'POST', body: '{}' });
    } catch {
      // Ignore transient network failures when closing tour
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vigilante Guided Tour"
      className="fixed inset-0 z-50 flex items-center justify-center bg-page/80 p-4"
    >
      <div className="surface w-full max-w-lg border-fill p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <span className="tabular-nums text-xs text-gold">
            Guided Tour · Step {stepIdx + 1} / {TOUR_STEPS.length}
          </span>
          <button
            type="button"
            onClick={completeAndClose}
            className="tabular-nums text-xs text-soft hover:text-ink"
          >
            Skip tour
          </button>
        </div>

        <h2 className="font-wide mt-4 text-lg text-ink">
          {current.title}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-soft">{current.body}</p>

        <div className="mt-6 flex items-center justify-between">
          <button
            type="button"
            disabled={stepIdx === 0}
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            className="btn btn-quiet disabled:opacity-35"
          >
            Previous
          </button>
          {stepIdx < TOUR_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setStepIdx((i) => i + 1)}
              className="btn btn-gold"
            >
              Next
            </button>
          ) : (
            <button
              type="button"
              onClick={completeAndClose}
              className="btn btn-gold"
            >
              Finish tour
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
