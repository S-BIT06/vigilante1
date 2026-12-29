import { duration, dollars, listed, plural, timeOf } from '../../lib/format';
import { fileOfServerTask, fileOfTask, STATE_LABEL, type CodeLine, type NightFile } from './night';
import type { DashboardData, Night, PullRequest } from './useDashboard';

/** A row of the table: a file of the picture with where it leads. */
export interface FileRow extends NightFile {
  label: string;
  note: string;
  link: { text: string; to: string; outside: boolean } | null;
  /** Every step on this file, for shifts that were started here. */
  steps?: string;
}

export interface Meter {
  label: string;
  value: number;
  of: number;
  show: (value: number) => string;
}

export interface DashboardView {
  mode: 'run' | 'done' | 'idle';
  title: string;
  text: string;
  files: FileRow[];
  meters: Meter[];
  /** Shifts that can be stopped. */
  stoppable: string[];
  liveLink: string;
}

const ORDER = { needs: 0, fixing: 1, testing: 1, checking: 1, draft: 2, waiting: 3, skipped: 4 };
const busy = ({ state }: NightFile) => state === 'fixing' || state === 'testing' || state === 'checking';
const shortName = (fullName: string) => fullName.split('/').pop() ?? fullName;

const time = (minutes: number, of: number): Meter => ({
  label: 'Shift time used',
  value: Math.min(of, Math.max(0, minutes)),
  of,
  show: (v) => `${duration(v)} of ${duration(of)}`,
});
const minutesBetween = (from: string, to: string | number) => (new Date(to).getTime() - Date.parse(from)) / 60_000;

/** The files of shifts, the ones that need a person first. */
export function rowsOf(nights: Night[], pullRequests: PullRequest[], changes: Record<string, CodeLine[]> = {}): FileRow[] {
  const byTask = new Map<string, PullRequest>(pullRequests.map((pr) => [pr.taskId, pr]));
  return nights.flatMap(({ shift, tasks }) =>
    tasks.map((task) => {
      const file = fileOfTask(task, task.prId ? changes[task.prId] : undefined);
      const pr = byTask.get(task.id);
      const settled = pr && { merged: 'Merged', closed: 'Closed', rejected: 'Turned down' }[pr.status];
      const why = file.state === 'needs' || file.state === 'skipped';
      const steps = `/night-shifts/${shift.id}/tasks/${task.id}`;
      return {
        ...file,
        steps,
        label: (file.state === 'draft' && settled) || STATE_LABEL[file.state],
        note: (why && task.failureReason) || task.sonarMessage,
        link:
          file.state === 'draft' && pr?.githubUrl
            ? { text: settled ? 'Open' : 'Review', to: pr.githubUrl, outside: true }
            : why
              ? { text: 'See why', to: steps, outside: false }
              : null,
      };
    }),
  ).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

function progress(files: NightFile[], total: number): string {
  if (total === 0) return 'Looking for files to fix';
  const finished = files.filter((file) => file.state !== 'waiting' && !busy(file)).length;
  return `Fixing file ${Math.min(total, finished + 1)} of ${total}`;
}

function review(ready: number, needs: number): string {
  if (ready > 0) return `${plural(ready, 'fix is', 'fixes are')} ready to review`;
  return needs > 0 ? `${plural(needs, 'file needs', 'files need')} a decision from you` : 'All files are done';
}

/** Turns what the server knows into what the dashboard says. */
export function viewOf(data: DashboardData, changes: Record<string, CodeLine[]>): DashboardView {
  const { nights, running, repositories, pullRequests, engine } = data;
  const job = engine?.activeMainJob;

  // A shift that was started on the server itself, not here
  if (!running && job?.status === 'running') {
    const files = engine!.recentTasks.map((task): FileRow => {
      const file = fileOfServerTask(task);
      const link = task.prUrl && file.state === 'draft' ? { text: 'Review', to: task.prUrl, outside: true } : null;
      return { ...file, label: STATE_LABEL[file.state], note: '', link };
    });
    const total = Math.max(job.tasksTotal, files.length);
    return {
      mode: 'run',
      title: total > 0 ? `Fixing file ${Math.min(total, job.tasksDone + 1)} of ${total}` : 'Looking for files to fix',
      text: `A shift on ${shortName(job.repo)} was started on your server, outside this app. It ends at ${timeOf(job.windowEnd)}.`,
      files,
      meters: [
        time(minutesBetween(job.windowStart, Date.now()), minutesBetween(job.windowStart, job.windowEnd)),
        { label: 'Files done', value: job.tasksDone, of: total, show: (v) => `${Math.round(v)} of ${total}` },
        { label: 'Open pull requests', value: job.pullRequests, of: 10, show: (v) => String(Math.round(v)) },
      ],
      stoppable: [],
      liveLink: '/night-shifts',
    };
  }

  if (nights.length === 0) {
    return {
      mode: 'idle',
      title: repositories.length > 0 ? 'Nothing is running' : 'Connect your first repository',
      text:
        repositories.length > 0
          ? 'Start a shift before you go to bed, and the fixes wait for you in the morning.'
          : 'Vigilante fixes small SonarQube issues in it overnight, and opens a draft pull request for each file.',
      files: [],
      meters: [],
      stoppable: [],
      liveLink: '/night-shifts',
    };
  }

  const files = rowsOf(nights, pullRequests, changes);
  const shifts = nights.map(({ shift }) => shift);
  const ids = new Set(shifts.map(({ id }) => id));
  const ready = pullRequests.filter((pr) => ids.has(pr.shiftId) && pr.status === 'ready').length;
  const needs = files.filter(({ state }) => state === 'needs').length;
  const working = files.some((file) => file.state === 'waiting' || busy(file));
  const where = listed([...new Set(shifts.map(({ repoFullName }) => shortName(repoFullName)))]);
  const last = shifts.reduce((a, b) => (a.endsAt > b.endsAt ? a : b));
  const sum = (of: (shift: (typeof shifts)[number]) => number) => shifts.reduce((total, shift) => total + of(shift), 0);
  const many = shifts.length > 1;
  const finishing = `${many ? 'They end' : 'It ends'} at ${timeOf(last.endsAt)}`;
  const stopping = shifts.every(({ status }) => status === 'pausing');

  const text = running
    ? stopping
      ? `The shift on ${where} is stopping. It finishes the step it is on first.`
      : `The ${many ? 'shifts' : 'shift'} on ${where} ${many ? 'end' : 'ends'} at ${timeOf(last.endsAt)}. ${many ? 'They go' : 'It goes'} on without you, even with your PC off.`
    : `The ${many ? 'last shifts' : 'last shift'} on ${where} finished at ${timeOf(last.completedAt ?? last.endsAt)}.${ready > 0 && needs > 0 ? ` ${plural(needs, 'file needs', 'files need')} a decision from you.` : ''}`;

  const openLimit = sum(({ config }) => config.maxPullRequests);
  const costLimit = sum(({ config }) => config.budgetLimitUsd);
  const repos = new Set(shifts.map(({ repositoryId }) => repositoryId));
  return {
    mode: running && (working || files.length === 0) ? 'run' : 'done',
    title: running && (working || files.length === 0) ? progress(files, files.length) : review(ready, needs),
    text: running && !working && files.length > 0 ? `Every file so far is done. ${finishing}, and new issues are looked for until then.` : text,
    files,
    meters: [
      time(minutesBetween(last.startedAt, running ? Date.now() : (last.completedAt ?? last.endsAt)), minutesBetween(last.startedAt, last.endsAt)),
      { label: 'Model cost', value: sum(({ budgetSpentUsd }) => budgetSpentUsd), of: costLimit, show: (v) => `$${v.toFixed(2)} of ${dollars(costLimit)}` },
      {
        label: 'Open pull requests',
        value: pullRequests.filter((pr) => repos.has(pr.repositoryId) && pr.status === 'ready').length,
        of: openLimit,
        show: (v) => `${Math.round(v)} of ${openLimit}`,
      },
    ],
    stoppable: running && !stopping ? shifts.filter(({ status }) => status === 'running').map(({ id }) => id) : [],
    liveLink: many ? '/night-shifts' : `/night-shifts/${last.id}`,
  };
}
