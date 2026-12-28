/** Turns the server's event log into sentences for the timeline of a shift and the steps of a task. */

export interface EngineEvent {
  id: string;
  task_id: string | null;
  kind: string;
  worker: string | null;
  detail: Record<string, unknown>;
  at: Date;
}

export interface TimelineEntry {
  type: 'info' | 'retry' | 'rejection' | 'takeover' | 'verification' | 'pr_opened' | 'error';
  title: string;
  detail: string;
}

const REASONS: Record<string, { why: string; next: string }> = {
  tests_failed: { why: 'The tests failed with the fix.', next: 'Fix this file by hand, or exclude it.' },
  build_failed: { why: 'The project no longer built with the fix.', next: 'Fix this file by hand, or exclude it.' },
  gate_failed: { why: "The fix did not pass SonarQube's quality gate.", next: 'Open the closed draft pull request to see what SonarQube reported.' },
  issue_still_present: { why: 'The issue was still there after the fix.', next: 'Fix this issue by hand, or switch its rule off.' },
  diff_guard: { why: 'The fix changed more than it was allowed to.', next: 'Fix this file by hand.' },
  empty_diff: { why: 'No change was made.', next: 'Look at the issue in SonarQube. It may be a false alarm.' },
  tirion_skip: { why: 'The model judged that this issue should not be changed.', next: 'Look at the issue in SonarQube. It may be a false alarm.' },
  tirion_error: { why: 'The fixing tool stopped with an error.', next: 'Start another shift. If it happens again, exclude this file.' },
  crash_loop: { why: 'The worker stopped several times while working on this file.', next: 'Exclude this file, or run its tests by hand.' },
  quota: { why: 'The model limit was reached.', next: 'It is tried again on its own.' },
  network: { why: 'The connection failed.', next: 'It is tried again on its own.' },
  timeout: { why: 'The fixing tool took too long.', next: 'It is tried again on its own.' },
  analysis_failed: { why: 'The SonarQube scan failed.', next: 'It is tried again on its own.' },
  analysis_timeout: { why: 'SonarQube took too long to answer.', next: 'It is tried again on its own.' },
  automatic_analysis: { why: 'SonarQube refused the scan.', next: 'Change that setting, and it is tried again on its own.' },
  pr_limit: { why: 'The limit of open pull requests is reached.', next: 'Review some, and Vigilante opens more.' },
};

export function explainReason(reason: string | null, error?: string | null): { why: string; next: string } {
  const known = REASONS[reason ?? ''] ?? {
    why: reason ? `Stopped: ${reason}.` : 'The shift ended before this file was finished.',
    next: reason ? 'Look at the task for details.' : 'It is picked up in the next shift.',
  };
  return error ? { ...known, why: `${known.why} ${error}` } : known;
}

const STOP_REASONS: Record<string, string> = {
  window_end: 'The time window ended.',
  budget: 'The model budget was used up.',
  user_safe_stop: 'You stopped it. Workers finish the step they are on.',
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function planEntry(detail: Record<string, unknown>): TimelineEntry {
  const { inserted } = detail as { inserted?: { tasks?: { inserted?: number } } };
  const added = Number(inserted?.tasks?.inserted ?? 0);
  return {
    type: 'info',
    title: added === 0 ? 'Checked for new issues: nothing to add' : `Planned fixes in ${added} file${added === 1 ? '' : 's'}`,
    detail: `SonarQube reports ${Number(detail.found ?? 0)} open issue(s), and ${Number(detail.safe ?? 0)} can be fixed with your rules. It is checked again every hour.`,
  };
}

/** Null for events that say nothing to a reader. `file` is the task's file, when the event has one. */
export function describeEvent({ kind, detail }: EngineEvent, file: string): TimelineEntry | null {
  const why = () => explainReason(text(detail.reason), text(detail.error)).why;
  switch (kind) {
    case 'scan':
      return detail.result === 'scanned'
        ? { type: 'info', title: 'Scanned the repository', detail: 'SonarQube had not seen the latest commit yet.' }
        : null;
    case 'plan':
      return planEntry(detail);
    case 'plan_failed':
      return { type: 'error', title: 'The repository could not be checked', detail: `${text(detail.error)} It is tried again every minute.` };
    case 'checkout_failed':
      return { type: 'error', title: 'The repository could not be prepared', detail: text(detail.error) };
    case 'claim':
      return Number(detail.claims) > 1
        ? { type: 'takeover', title: `Picked up ${file} again`, detail: 'The worker before had stopped. Finished steps are kept.' }
        : { type: 'info', title: `Started on ${file}`, detail: '' };
    case 'attempt_failed':
      return { type: 'retry', title: `First try on ${file} was not good enough`, detail: why() };
    case 'needs_human':
    case 'crash_loop':
      return { type: 'rejection', title: `${file} needs you`, detail: explainReason(kind === 'crash_loop' ? kind : text(detail.reason), text(detail.error)).why };
    case 'skipped':
      return { type: 'rejection', title: `Skipped ${file}`, detail: why() };
    case 'pause':
      return { type: 'info', title: `Waiting to continue ${file}`, detail: explainReason(text(detail.reason), text(detail.detail)).why };
    case 'gate_pass':
      return { type: 'verification', title: `The fix of ${file} passed every check`, detail: '' };
    case 'pr':
      return { type: 'pr_opened', title: `Draft pull request ready for ${file}`, detail: text(detail.url) };
    case 'pr_limit':
      return { type: 'info', title: `${text(detail.open)} pull requests are waiting for you`, detail: 'Vigilante opens more as you review them.' };
    case 'pr_close_failed':
      return { type: 'error', title: `The draft pull request of ${file} could not be closed`, detail: 'Close it on GitHub. Its fix did not pass.' };
    case 'job_stopped':
      return { type: 'info', title: 'The shift is ending', detail: STOP_REASONS[text(detail.reason)] ?? text(detail.reason) };
    case 'leftovers_closed':
      return Array.isArray(detail.closed) && detail.closed.length > 0
        ? { type: 'info', title: 'Closed draft pull requests that were not fully checked', detail: detail.closed.map((n) => `#${n}`).join(', ') }
        : null;
    default:
      return null;
  }
}
