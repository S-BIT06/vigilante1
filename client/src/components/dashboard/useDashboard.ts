import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { codeOfDiff, type CodeLine, type TaskRecord } from './night';

export interface ShiftSummary {
  id: string;
  repositoryId: string;
  status: string;
  isDryRun: boolean;
  repoFullName: string;
  budgetSpentUsd: number;
  config: { budgetLimitUsd: number; maxPullRequests: number };
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  taskCounts: { needsYou: number };
}

export interface Repository {
  id: string;
  fullName: string;
  selectedBranch: string;
}

export interface PullRequest {
  id: string;
  shiftId: string;
  taskId: string;
  repositoryId: string;
  status: string;
  githubUrl: string | null;
}

export interface ServerJob {
  repo: string;
  status: string;
  windowStart: string;
  windowEnd: string;
  budgetUsd: number;
  tasksTotal: number;
  tasksDone: number;
  pullRequests: number;
}

export interface Engine {
  postgresConnected: boolean;
  activeMainJob: ServerJob | null;
  recentTasks: Array<{ id: string; file: string; status: string; step?: string | null; attempts?: number; prUrl?: string | null }>;
  note: string;
}

export interface Integrations {
  github?: { connected: boolean };
  sonarqube?: { connected: boolean };
  llmDefault?: { connected: boolean; modelName?: string };
}

export interface Night {
  shift: ShiftSummary;
  tasks: TaskRecord[];
  events: Array<{ id: string; title: string; createdAt: string }>;
}

export interface DashboardData {
  /** The shifts that run now or, when none does, those of the last days that left something to review. */
  nights: Night[];
  running: boolean;
  repositories: Repository[];
  pullRequests: PullRequest[];
  engine: Engine | null;
  integrations: Integrations | null;
}

const RECENT_MS = 3 * 24 * 60 * 60_000;
/** Changes shown in the picture at a time. */
const CHANGES = 9;

function shownShifts(shifts: ShiftSummary[], pullRequests: PullRequest[]) {
  const active = shifts.filter(({ status }) => status === 'running' || status === 'pausing');
  if (active.length > 0) return { running: true, shown: active };
  const left = shifts.filter(
    (shift) =>
      !shift.isDryRun &&
      Date.now() - Date.parse(shift.completedAt ?? shift.endsAt) < RECENT_MS &&
      (shift.taskCounts.needsYou > 0 || pullRequests.some((pr) => pr.shiftId === shift.id && pr.status === 'ready')),
  );
  return { running: false, shown: left };
}

async function load(): Promise<DashboardData> {
  const [{ shifts }, { repositories }, { pullRequests }, engine, integrations] = await Promise.all([
    apiRequest<{ shifts: ShiftSummary[] }>('/api/shifts'),
    apiRequest<{ repositories: Repository[] }>('/api/repositories'),
    apiRequest<{ pullRequests: PullRequest[] }>('/api/pull-requests'),
    apiRequest<{ engine: Engine }>('/api/engine/status').catch(() => null),
    apiRequest<Integrations>('/api/integrations').catch(() => null),
  ]);
  const { running, shown } = shownShifts(shifts, pullRequests);
  const nights = await Promise.all(shown.map(({ id }) => apiRequest<Night>(`/api/shifts/${id}`)));
  return { nights, running, repositories, pullRequests, engine: engine?.engine ?? null, integrations };
}

/** Everything the dashboard shows, kept up to date while a shift runs. */
export function useDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The change of each finished file, by its pull request. */
  const [changes, setChanges] = useState<Record<string, CodeLine[]>>({});
  const asked = useRef(new Set<string>());
  const newest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++newest.current;
    try {
      const next = await load();
      if (mine !== newest.current) return;
      const finished = next.nights
        .flatMap(({ tasks }) => tasks)
        .flatMap(({ status, prId }) => (status === 'done' && prId ? [prId] : []))
        .slice(-CHANGES)
        .filter((id) => !asked.current.has(id));
      const first = asked.current.size === 0;
      const loaded = Promise.all(
        finished.map(async (id) => {
          asked.current.add(id);
          const { diff } = await apiRequest<{ diff: string | null }>(`/api/pull-requests/${id}/changes`).catch(() => ({ diff: null }));
          return [id, codeOfDiff(diff ?? '')] as const;
        }),
      ).then((found) => {
        if (found.length > 0) setChanges((known) => ({ ...known, ...Object.fromEntries(found) }));
      });
      // Later on, the change comes before the news that its file is done, so the picture can show both at once
      if (!first) await loaded;
      setData((shown) => (mine === newest.current ? next : shown));
      setError(null);
    } catch (err) {
      if (mine === newest.current) setError(err instanceof Error ? err.message : 'The dashboard could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The server says when something happened. A slow check besides that finds shifts that start or end by themselves.
  const live = data?.running ? data.nights.map(({ shift }) => shift.id).join(' ') : '';
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined;
    const news = () => {
      clearTimeout(soon);
      soon = setTimeout(() => void refresh(), 250);
    };
    const streams = live
      .split(' ')
      .filter(Boolean)
      .map((id) => {
        const stream = new EventSource(`/api/shifts/${id}/stream`, { withCredentials: true });
        for (const kind of ['task_update', 'shift_update', 'timeline_event']) stream.addEventListener(kind, news);
        return stream;
      });
    const slow = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30_000);
    document.addEventListener('visibilitychange', news);
    return () => {
      clearTimeout(soon);
      clearInterval(slow);
      document.removeEventListener('visibilitychange', news);
      for (const stream of streams) stream.close();
    };
  }, [live, refresh]);

  return { data, error, changes, refresh };
}
