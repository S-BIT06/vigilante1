import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { baseName, fileOfTask, STATE_LABEL, type TaskRecord } from '../components/dashboard/night';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';
import { DiffViewer } from '../components/ui/DiffViewer';
import { TraceTree, type TraceNode } from '../components/ui/TraceTree';

interface TaskDetailRecord extends TaskRecord {
  shiftId: string;
  lineNumber: number;
  sonarRule: string;
  modelUsed: string | null;
  assignedWorkerId: string | null;
  tokensUsed: number;
  costUsd: number;
  diffText: string | null;
  testOutput: string | null;
  qualityGateStatus: string | null;
  issueGone: boolean;
  userActionHint: string | null;
  trace: TraceNode[];
}

export const TaskDetailPage: React.FC = () => {
  const { shiftId, taskId } = useParams();
  const [task, setTask] = useState<TaskDetailRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTask = useCallback(async () => {
    if (!shiftId || !taskId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ task: TaskDetailRecord }>(
        `/api/shifts/${shiftId}/tasks/${taskId}`,
      );
      setTask(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This file could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [shiftId, taskId]);

  useEffect(() => {
    void loadTask();
  }, [loadTask]);

  if (!task) {
    return (
      <div className="page">
        <StatePanel loading={loading} error={error} onRetry={loadTask} empty emptyTitle="This file is not part of the shift" />
      </div>
    );
  }

  const checked = task.status === 'done' || task.qualityGateStatus;
  const facts: Array<[string, React.ReactNode]> = [
    ['State', STATE_LABEL[fileOfTask(task).state]],
    ['Tries', `${task.attemptCount} of 2`],
    ['SonarQube rule', `${task.sonarRule}, line ${task.lineNumber}`],
    ...(checked
      ? ([
          ['SonarQube check', task.qualityGateStatus === 'OK' ? 'Passed' : (task.qualityGateStatus ?? 'Not finished')],
          ['The issue', task.issueGone ? 'Gone' : 'Still there'],
        ] as Array<[string, string]>)
      : []),
    ...(task.modelUsed ? ([['Model', task.modelUsed]] as Array<[string, string]>) : []),
    ['Model cost', `$${task.costUsd.toFixed(2)}`],
  ];
  return (
    <div className="page">
      <Link to={`/night-shifts/${shiftId}`} className="link mb-5 inline-block">
        Back to the shift
      </Link>
      <PageHead title={baseName(task.filePath)} text={task.sonarMessage}>
        {task.prId && (
          <Link to="/pull-requests" className="btn btn-gold">
            Go to its pull request
          </Link>
        )}
      </PageHead>

      {task.failureReason && (
        <section className="mb-10 max-w-[940px] border-l-[3px] border-need pl-6">
          <h2 className="font-title text-[22px] font-semibold text-need">Why it stopped</h2>
          <p className="mt-2">{task.failureReason}</p>
          {task.userActionHint && <p className="mt-1 text-soft">{task.userActionHint}</p>}
        </section>
      )}

      <div className="grid items-start gap-x-14 gap-y-11 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-12">
          {task.diffText && (
            <section>
              <h2 className="font-title mb-4 text-[22px] font-semibold">The change</h2>
              <DiffViewer diffText={task.diffText} />
            </section>
          )}
          <section>
            <h2 className="font-title mb-2 text-[22px] font-semibold">Every step</h2>
            <TraceTree nodes={task.trace} />
          </section>
          {task.testOutput && (
            <section>
              <h2 className="font-title mb-4 text-[22px] font-semibold">What the tests said</h2>
              <pre className="max-h-96 overflow-auto rounded border border-line p-4 font-mono text-sm text-soft">{task.testOutput}</pre>
            </section>
          )}
        </div>
        <aside className="surface px-7 pb-7 pt-6 [overflow-wrap:anywhere]">
          <h2 className="font-title text-[22px] font-semibold">This file</h2>
          <p className="mt-2 text-soft">{task.filePath}</p>
          <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2.5">
            {facts.map(([name, value]) => (
              <React.Fragment key={name}>
                <dt className="text-soft">{name}</dt>
                <dd className="text-right">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        </aside>
      </div>
    </div>
  );
};
