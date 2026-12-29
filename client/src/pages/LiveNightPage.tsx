import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { FilesTable } from '../components/dashboard/FilesTable';
import type { TaskRecord } from '../components/dashboard/night';
import type { Engine, PullRequest, ShiftSummary } from '../components/dashboard/useDashboard';
import { rowsOf } from '../components/dashboard/view';
import { Notice } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { apiRequest } from '../lib/api';
import { dayAndTime, dollars, plural, recent, timeOf } from '../lib/format';

interface EventRecord {
  id: string;
  taskId: string | null;
  eventType: string;
  title: string;
  detail: string;
  createdAt: string;
}

interface Worker {
  id: string;
  slotName: string;
  status: string;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
}

interface Detail {
  shift: ShiftSummary;
  tasks: TaskRecord[];
  events: EventRecord[];
  workers: Worker[];
}

const isActive = ({ status }: { status: string }) => status === 'running' || status === 'pausing';

function stateOf(shift: ShiftSummary): string {
  if (shift.isDryRun) return 'Dry run';
  if (shift.status === 'running') return `Running until ${timeOf(shift.endsAt)}`;
  if (shift.status === 'pausing') return 'Stopping';
  return 'Finished';
}

const messageOf = (err: unknown, otherwise: string) => (err instanceof Error ? err.message : otherwise);

/* All shifts */

interface ListedShift extends ShiftSummary {
  taskCounts: { total: number; done: number; needsYou: number };
}

const ShiftList: React.FC = () => {
  const [shifts, setShifts] = useState<ListedShift[] | null>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, status] = await Promise.all([
        apiRequest<{ shifts: ListedShift[] }>('/api/shifts'),
        apiRequest<{ engine: Engine }>('/api/engine/status').catch(() => null),
      ]);
      setShifts(list.shifts);
      setEngine(status?.engine ?? null);
    } catch (err) {
      setError(messageOf(err, 'The shifts could not be loaded.'));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const job = engine?.activeMainJob;
  const outside = job?.status === 'running' && !shifts?.some(isActive) ? job : null;
  return (
    <div className="page">
      <PageHead title="Shifts" text="Each shift works through one repository while you are away.">
        <Link to="/night-shifts/new" className="btn btn-gold">
          Start a shift
        </Link>
      </PageHead>
      {outside && (
        <div className="mb-8">
          <Notice>
            A shift on {outside.repo} was started on your server, outside this app. It has finished {outside.tasksDone} of{' '}
            {plural(outside.tasksTotal, 'file')} and ends at {timeOf(outside.windowEnd)}.
          </Notice>
        </div>
      )}
      <StatePanel
        loading={!shifts && !error}
        error={error}
        onRetry={() => void load()}
        empty={shifts?.length === 0}
        emptyTitle="No shifts yet"
        emptyDescription="Start your first one before you go to bed, and look at its fixes in the morning."
      >
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Repository</th>
              <th scope="col">Started</th>
              <th scope="col">State</th>
              <th scope="col" className="wide-only">
                Drafts
              </th>
              <th scope="col" className="wide-only">
                Need you
              </th>
              <td />
            </tr>
          </thead>
          <tbody>
            {shifts?.map((shift) => (
              <tr key={shift.id}>
                <th scope="row">{shift.repoFullName}</th>
                <td>{dayAndTime(shift.startedAt)}</td>
                <td className={isActive(shift) ? '!text-gold' : ''}>{stateOf(shift)}</td>
                <td className="wide-only tabular-nums">
                  {shift.taskCounts.done} of {shift.taskCounts.total}
                </td>
                <td className={`wide-only tabular-nums ${shift.taskCounts.needsYou > 0 ? '!text-need' : ''}`}>{shift.taskCounts.needsYou}</td>
                <td>
                  <Link to={`/night-shifts/${shift.id}`} className="link" aria-label={`Open the shift on ${shift.repoFullName} of ${dayAndTime(shift.startedAt)}`}>
                    Open
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </StatePanel>
    </div>
  );
};

/* One shift, live */

const FILTERS: Array<{ label: string; kinds: string[] | null }> = [
  { label: 'Everything', kinds: null },
  { label: 'Drafts', kinds: ['pr_opened', 'verification'] },
  { label: 'Second tries', kinds: ['retry'] },
  { label: 'Problems', kinds: ['rejection', 'error'] },
  { label: 'Restarts', kinds: ['takeover'] },
];

const Log: React.FC<{ shiftId: string; events: EventRecord[] }> = ({ shiftId, events }) => {
  const [filter, setFilter] = useState(FILTERS[0]);
  const shown = events.filter(({ eventType }) => !filter.kinds || filter.kinds.includes(eventType));
  return (
    <section className="min-w-0">
      <h2 className="font-title text-[22px] font-semibold">Every step</h2>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Which steps to show">
        {FILTERS.map((item) => (
          <button key={item.label} type="button" aria-pressed={item === filter} onClick={() => setFilter(item)} className="choice">
            {item.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="mt-6 text-soft">Nothing of this kind has happened.</p>
      ) : (
        <ol className="mt-3">
          {shown.map(({ id, taskId, eventType, title, detail, createdAt }) => (
            <li key={id} className="arrive grid grid-cols-[84px_1fr] gap-x-4 border-b border-line py-3.5 last:border-0">
              <time dateTime={createdAt} className="tabular-nums text-soft">
                {recent(createdAt)}
              </time>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <div className={`font-medium ${eventType === 'rejection' || eventType === 'error' ? 'text-need' : ''}`}>
                  {taskId ? (
                    <Link to={`/night-shifts/${shiftId}/tasks/${taskId}`} className="hover:underline">
                      {title}
                    </Link>
                  ) : (
                    title
                  )}
                </div>
                {detail && (
                  <p className="mt-0.5 text-sm text-soft">
                    {/^https:\/\/\S+$/.test(detail) ? (
                      <a href={detail} target="_blank" rel="noreferrer" className="hover:underline">
                        {detail}
                      </a>
                    ) : (
                      detail
                    )}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};

const ShiftView: React.FC<{ shiftId: string }> = ({ shiftId }) => {
  const { refreshSession } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [pullRequests, setPullRequests] = useState<PullRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lost, setLost] = useState(false);

  const load = useCallback(async () => {
    try {
      const [next, prs] = await Promise.all([
        apiRequest<Detail>(`/api/shifts/${shiftId}`),
        apiRequest<{ pullRequests: PullRequest[] }>('/api/pull-requests'),
      ]);
      setDetail(next);
      setPullRequests(prs.pullRequests);
      setError(null);
    } catch (err) {
      setError(messageOf(err, 'The shift could not be loaded.'));
    }
  }, [shiftId]);
  useEffect(() => {
    void load();
  }, [load]);

  const active = Boolean(detail && isActive(detail.shift));
  useEffect(() => {
    if (!active) return;
    const stream = new EventSource(`/api/shifts/${shiftId}/stream`, { withCredentials: true });
    stream.onopen = () => {
      setLost(false);
      void load();
    };
    stream.onerror = () => setLost(true);
    for (const kind of ['task_update', 'worker_update', 'timeline_event']) stream.addEventListener(kind, () => void load());
    stream.addEventListener('shift_update', () => {
      void load();
      void refreshSession();
    });
    return () => stream.close();
  }, [active, shiftId, load, refreshSession]);

  const stop = async () => {
    try {
      await apiRequest(`/api/shifts/${shiftId}/stop-safely`, { method: 'POST', body: '{}' });
      await Promise.all([load(), refreshSession()]);
    } catch (err) {
      setError(messageOf(err, 'The shift could not be stopped.'));
    }
  };

  if (!detail) {
    return (
      <div className="page">
        <StatePanel loading={!error} error={error} onRetry={() => void load()} />
      </div>
    );
  }

  const { shift, tasks, events, workers } = detail;
  const ends = shift.isDryRun
    ? 'A dry run. Nothing was changed.'
    : shift.status === 'running'
      ? `The shift ends at ${timeOf(shift.endsAt)}. You can close this page and turn off your PC.`
      : shift.status === 'pausing'
        ? 'The shift is stopping. It finishes the step it is on first.'
        : `The shift finished on ${dayAndTime(shift.completedAt ?? shift.endsAt)}.`;
  return (
    <div className="page">
      <PageHead title={shift.repoFullName.split('/').pop() ?? ''} text={ends}>
        {shift.status === 'running' && (
          <button type="button" onClick={() => void stop()} className="btn btn-quiet">
            Stop the shift
          </button>
        )}
        {!active && !shift.isDryRun && (
          <Link to="/reports" className="btn btn-quiet">
            Read the report
          </Link>
        )}
        {!active && (
          <Link to={`/night-shifts/new?repoId=${shift.repositoryId}`} className="btn btn-gold">
            {shift.isDryRun ? 'Start the shift' : 'Start another shift'}
          </Link>
        )}
      </PageHead>

      {(error || (active && lost)) && (
        <div className="mb-8">
          <Notice kind="need">{error ?? 'The connection to your server was lost. The shift goes on, and this page catches up by itself.'}</Notice>
        </div>
      )}

      <FilesTable files={rowsOf([detail], pullRequests)} title={plural(tasks.length, 'file')} />

      <div className="mt-14 grid items-start gap-x-14 gap-y-11 lg:grid-cols-[1fr_320px]">
        <Log shiftId={shift.id} events={events} />
        <aside className="surface px-7 pb-8 pt-6">
          <h2 className="font-title text-[22px] font-semibold">This shift</h2>
          <dl className="mt-4 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2.5">
            <dt className="text-soft">Started</dt>
            <dd>{dayAndTime(shift.startedAt)}</dd>
            <dt className="text-soft">Model cost</dt>
            <dd className="tabular-nums">
              ${shift.budgetSpentUsd.toFixed(2)} of {dollars(shift.config.budgetLimitUsd)}
            </dd>
            <dt className="text-soft">Open pull requests</dt>
            <dd>at most {shift.config.maxPullRequests}</dd>
          </dl>
          {active && workers.length > 0 && (
            <>
              <h3 className="font-title mt-8 text-lg font-semibold">Workers on your server</h3>
              <ul className="mt-3 space-y-3">
                {workers.map((worker) => {
                  const task = tasks.find(({ id }) => id === worker.currentTaskId);
                  return (
                    <li key={worker.id} className="[overflow-wrap:anywhere]">
                      <div className="font-medium">{worker.slotName}</div>
                      <div className="text-sm text-soft">{task ? `Works on ${task.filePath}` : `Ready, last seen at ${timeOf(worker.lastHeartbeatAt)}`}</div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
};

export const LiveNightPage: React.FC = () => {
  const { shiftId } = useParams();
  return shiftId ? <ShiftView key={shiftId} shiftId={shiftId} /> : <ShiftList />;
};
