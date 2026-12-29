import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DashboardPage } from '../pages/DashboardPage';
import { fileOfTask, type TaskRecord } from '../components/dashboard/night';
import { apiRequest } from '../lib/api';

vi.mock('../lib/api', () => ({ apiRequest: vi.fn() }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ refreshSession }) }));
const refreshSession = vi.fn();

/** Stands in for the server's live news, so a test can send some. */
class Stream {
  static open: Stream[] = [];
  heard: Record<string, () => void> = {};
  constructor(readonly url: string) {
    Stream.open.push(this);
  }
  addEventListener(kind: string, listener: () => void) {
    this.heard[kind] = listener;
  }
  close() {
    Stream.open = Stream.open.filter((stream) => stream !== this);
  }
}
vi.stubGlobal('EventSource', Stream);

const HOUR = 60 * 60_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const repository = { id: 'r1', fullName: 'me/shop', selectedBranch: 'main' };
const shift = {
  id: 's1',
  repositoryId: 'r1',
  status: 'running',
  isDryRun: false,
  repoFullName: 'me/shop',
  budgetSpentUsd: 1.25,
  config: { budgetLimitUsd: 10, maxPullRequests: 10 },
  startedAt: at(-1),
  endsAt: at(3),
  completedAt: null,
  taskCounts: { needsYou: 0 },
};
const task = (id: string, filePath: string, status: string, extra: object = {}) => ({
  id,
  filePath,
  status,
  sonarRule: 'S1128',
  sonarMessage: "Remove this unused import of 'fs'.",
  attemptCount: 1,
  prId: null,
  stage: null,
  failureReason: null,
  ...extra,
});
const pullRequest = { id: 'p1', shiftId: 's1', taskId: 't1', repositoryId: 'r1', status: 'ready', githubUrl: 'https://github.com/me/shop/pull/1' };
const connected = { github: { connected: true }, sonarqube: { connected: true } };
const engine = { postgresConnected: true, activeMainJob: null, recentTasks: [], note: '' };

let answers: Record<string, unknown>;
const show = () => render(<MemoryRouter><DashboardPage /></MemoryRouter>);
const title = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('the dashboard', () => {
  beforeEach(() => {
    Stream.open = [];
    answers = {
      '/api/shifts': { shifts: [] },
      '/api/repositories': { repositories: [repository] },
      '/api/pull-requests': { pullRequests: [] },
      '/api/engine/status': { engine },
      '/api/integrations': connected,
    };
    vi.mocked(apiRequest).mockReset().mockImplementation(async (path: string) => {
      if (!(path in answers)) throw new Error(`unexpected request ${path}`);
      return answers[path] as never;
    });
  });

  const running = () => {
    answers['/api/shifts'] = { shifts: [shift] };
    answers['/api/shifts/s1'] = {
      shift,
      tasks: [task('t1', 'src/done.ts', 'done', { prId: 'p1' }), task('t2', 'src/now.ts', 'fixing', { stage: 'fixing' }), task('t3', 'src/later.ts', 'queued')],
      events: [{ id: 'e1', title: 'Opened a draft pull request', createdAt: at(-0.2) }],
    };
    answers['/api/pull-requests'] = { pullRequests: [pullRequest] };
    answers['/api/pull-requests/p1/changes'] = { diff: "@@ -1,2 +1 @@\n-import fs from 'fs';\n const a = 1;" };
  };

  it('shows what a running shift is doing, the limits and what happened', async () => {
    running();
    show();
    expect(await title('Fixing file 2 of 3')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /A picture of the shift: Fixing file 2 of 3/ })).toBeInTheDocument();
    const row = screen.getByRole('row', { name: /done/ });
    expect(within(row).getByRole('link', { name: /Review/ })).toHaveAttribute('href', pullRequest.githubUrl);
    expect(screen.getByRole('row', { name: /later/ })).toHaveTextContent('Waiting');
    expect(screen.getByText('Model cost')).toBeInTheDocument();
    expect(screen.getByText('Opened a draft pull request')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Watch it live' })).toHaveAttribute('href', '/night-shifts/s1');
  });

  it('follows the news from the server without a reload', async () => {
    running();
    show();
    await title('Fixing file 2 of 3');
    expect(Stream.open.map(({ url }) => url)).toEqual(['/api/shifts/s1/stream']);
    answers['/api/shifts'] = { shifts: [{ ...shift, status: 'completed', completedAt: at(0) }] };
    answers['/api/shifts/s1'] = { shift: { ...shift, status: 'completed', completedAt: at(0) }, tasks: [task('t1', 'src/done.ts', 'done', { prId: 'p1' })], events: [] };
    act(() => Stream.open[0].heard.task_update());
    expect(await title('1 fix is ready to review')).toBeInTheDocument();
    expect(Stream.open).toHaveLength(0);
  });

  it('counts only the tries that failed', () => {
    const tries = (status: string, attemptCount: number) => fileOfTask(task('t', 'a.ts', status, { attemptCount }) as TaskRecord).tries;
    expect([tries('fixing', 1), tries('verifying', 1), tries('done', 1)]).toEqual([0, 0, 0]);
    expect([tries('fixing', 2), tries('done', 2)]).toEqual([1, 1]);
    expect(tries('needs_you', 2)).toBe(2);
  });

  it('stops the running shift', async () => {
    running();
    answers['/api/shifts/s1/stop-safely'] = {};
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop the shift' }));
    expect(apiRequest).toHaveBeenCalledWith('/api/shifts/s1/stop-safely', { method: 'POST', body: '{}' });
  });

  it('shows a shift that was started on the server, outside the app', async () => {
    answers['/api/engine/status'] = {
      engine: {
        ...engine,
        activeMainJob: { repo: 'me/shop', status: 'running', windowStart: at(-0.25), windowEnd: at(0.75), budgetUsd: 5, tasksTotal: 4, tasksDone: 1, pullRequests: 1 },
        recentTasks: [{ id: '1', file: 'src/index.ts', status: 'done' }],
      },
    };
    show();
    expect(await title('Fixing file 2 of 4')).toBeInTheDocument();
    expect(screen.getByText(/was started on your server, outside this app/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Stop/ })).not.toBeInTheDocument();
  });

  it('says what to do when nothing runs', async () => {
    show();
    expect(await title('Nothing is running')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a shift' })).toHaveAttribute('href', '/night-shifts/new');
    expect(screen.getByRole('link', { name: 'Start a shift on me/shop' })).toHaveAttribute('href', '/night-shifts/new?repoId=r1');
  });

  it('starts with connecting a repository when there is none', async () => {
    answers['/api/repositories'] = { repositories: [] };
    show();
    expect(await title('Connect your first repository')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect a repository' })).toHaveAttribute('href', '/setup');
  });

  it('says so when the server does not answer', async () => {
    delete answers['/api/shifts'];
    show();
    expect(await screen.findByText(/unexpected request/)).toBeInTheDocument();
  });
});
