/** What the dashboard shows of a night, whether it comes from the app, straight from the server, or from the demo. */

export type FileState = 'waiting' | 'fixing' | 'testing' | 'checking' | 'draft' | 'needs' | 'skipped';

/** One line of a change: ' ' stays, '-' goes, '+' is new. */
export type CodeLine = { kind: ' ' | '-' | '+'; text: string };

export interface NightFile {
  id: string;
  path: string;
  state: FileState;
  /** Failed tries so far. One more than before means the fix goes back to the server. */
  tries: number;
  /** What SonarQube asks for. */
  what: string;
  /** The change, once it is known. */
  code?: CodeLine[];
}

export const STATE_LABEL: Record<FileState, string> = {
  waiting: 'Waiting',
  fixing: 'Fixing',
  testing: 'Testing',
  checking: 'Checking',
  draft: 'Draft ready',
  needs: 'Needs you',
  skipped: 'Skipped',
};

/** A task of a shift, as the app's server sends it. */
export interface TaskRecord {
  id: string;
  filePath: string;
  sonarMessage: string;
  status: 'queued' | 'fixing' | 'verifying' | 'done' | 'skipped' | 'needs_you';
  stage: 'fixing' | 'testing' | 'checking' | null;
  attemptCount: number;
  prId: string | null;
  failureReason: string | null;
}

export function fileOfTask(task: TaskRecord, code?: CodeLine[]): NightFile {
  const states = { queued: 'waiting', fixing: 'fixing', verifying: 'testing', done: 'draft', skipped: 'skipped', needs_you: 'needs' } as const;
  const busy = task.status === 'fixing' || task.status === 'verifying';
  return {
    id: task.id,
    path: task.filePath,
    state: (busy && task.stage) || states[task.status],
    // The count of a busy task includes the try under way, and that of a finished one the try that worked
    tries: busy || task.status === 'done' ? Math.max(0, task.attemptCount - 1) : task.attemptCount,
    what: task.sonarMessage,
    code,
  };
}

/** A file of a shift that was started on the server itself, so the app has no task for it. */
export function fileOfServerTask(task: { id: string; file: string; status: string; step?: string | null; attempts?: number }): NightFile {
  const states: Record<string, FileState> = { done: 'draft', needs_human: 'needs', skipped: 'skipped' };
  const running = task.step === 'verifying' || task.step === 'pushed' ? 'testing' : 'fixing';
  return {
    id: task.id,
    path: task.file,
    state: task.status === 'running' ? running : (states[task.status] ?? 'waiting'),
    tries: task.attempts ?? 0,
    what: '',
  };
}

/** Lines that fit in the server box. */
const ROOM = 6;

/** The first change of a unified diff, cut to what fits in the server box. */
export function codeOfDiff(diff: string): CodeLine[] {
  const lines = diff
    .split('\n')
    .filter((line) => !/^(@@|--- |\+\+\+ |\\)/.test(line))
    .map((line): CodeLine => ({
      kind: line[0] === '+' || line[0] === '-' ? line[0] : ' ',
      text: line.slice(1).replace(/\t/g, '  '),
    }));
  const first = lines.findIndex((line) => line.kind !== ' ');
  if (first < 0) return [];
  const from = Math.max(0, Math.min(first - 1, lines.length - ROOM));
  const shown = lines.slice(from, from + ROOM);
  // The indent that all lines share says nothing here
  const indent = Math.min(...shown.filter((line) => line.text.trim()).map((line) => line.text.search(/\S/)));
  return shown.map((line) => ({ ...line, text: line.text.slice(Number.isFinite(indent) ? indent : 0) }));
}

export const baseName = (path: string) => path.split('/').pop() ?? path;
