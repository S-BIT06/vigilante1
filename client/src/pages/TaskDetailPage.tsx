import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, ExternalLink, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatePanel } from '../components/ui/StatePanel';
import { DiffViewer } from '../components/ui/DiffViewer';
import { TraceTree, type TraceNode } from '../components/ui/TraceTree';

interface TaskDetailRecord {
  id: string;
  shiftId: string;
  filePath: string;
  lineNumber: number;
  sonarRule: string;
  sonarMessage: string;
  status: string;
  attemptCount: number;
  modelUsed: string | null;
  assignedWorkerId: string | null;
  tokensUsed: number;
  costUsd: number;
  diffText: string | null;
  testOutput: string | null;
  qualityGateStatus: string | null;
  issueGone: boolean;
  failureReason: string | null;
  userActionHint: string | null;
  prId: string | null;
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
      setError(err instanceof Error ? err.message : 'Unable to load task.');
    } finally {
      setLoading(false);
    }
  }, [shiftId, taskId]);

  useEffect(() => {
    void loadTask();
  }, [loadTask]);

  return (
    <div className="page">
      <Link
        to={shiftId ? `/night-shifts/${shiftId}` : '/night-shifts'}
        className="mb-4 inline-flex items-center gap-1.5 tabular-nums text-xs text-gold hover:text-ink"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Live Night View
      </Link>

      <StatePanel loading={loading} error={error} onRetry={loadTask} empty={!task}>
        {task && (
          <div className="space-y-6">
            <header className="surface p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <span className="tabular-nums text-xs text-gold">
                    {task.sonarRule} · Line {task.lineNumber}
                  </span>
                  <h1 className="tabular-nums mt-1 text-xl font-semibold text-ink">
                    {task.filePath}
                  </h1>
                  <p className="mt-2 text-sm text-soft">{task.sonarMessage}</p>
                </div>
                {task.prId && (
                  <Link
                    to="/pull-requests"
                    className="btn btn-gold"
                  >
                    View Pull Request <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>

              {/* Telemetry Strip */}
              <div className="mt-5 grid gap-3 border-t border-line pt-4 sm:grid-cols-5 tabular-nums text-xs">
                <div>
                  <span className="block text-xs text-soft">Status</span>
                  <span className="text-ink">{task.status}</span>
                </div>
                <div>
                  <span className="block text-xs text-soft">Attempts</span>
                  <span className="text-ink">{task.attemptCount} / 2</span>
                </div>
                <div>
                  <span className="block text-xs text-soft">Model</span>
                  <span className="text-ink">{task.modelUsed || '—'}</span>
                </div>
                <div>
                  <span className="block text-xs text-soft">Worker</span>
                  <span className="text-ink">{task.assignedWorkerId || '—'}</span>
                </div>
                <div>
                  <span className="block text-xs text-soft">Cost</span>
                  <span className="text-gold">
                    ${task.costUsd.toFixed(4)} ({task.tokensUsed} tok)
                  </span>
                </div>
              </div>
            </header>

            {/* Failure guidance if applicable */}
            {task.failureReason && (
              <section className="surface border-need/50 bg-need/5 p-5">
                <h2 className="font-title text-sm font-semibold text-need">
                  Why this stopped &amp; what you can do
                </h2>
                <p className="mt-2 text-sm text-ink">{task.failureReason}</p>
                {task.userActionHint && (
                  <p className="mt-2 tabular-nums text-xs text-gold">
                    Recommended next step: {task.userActionHint}
                  </p>
                )}
              </section>
            )}

            {/* Triple-Gate Verification Badges */}
            <section className="grid gap-4 sm:grid-cols-2">
              <div className="surface flex items-center justify-between p-4">
                <span className="tabular-nums text-xs text-soft">
                  SonarQube Quality Gate
                </span>
                <span className="flex items-center gap-1.5 tabular-nums text-xs">
                  {task.qualityGateStatus === 'OK' ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-gold" />
                      <span className="text-gold">OK</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-need" />
                      <span className="text-need">{task.qualityGateStatus || 'Pending'}</span>
                    </>
                  )}
                </span>
              </div>
              <div className="surface flex items-center justify-between p-4">
                <span className="tabular-nums text-xs text-soft">
                  Issue Verified Gone
                </span>
                <span className="flex items-center gap-1.5 tabular-nums text-xs">
                  {task.issueGone ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-gold" />
                      <span className="text-gold">Yes — Closed</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-need" />
                      <span className="text-need">Not yet verified</span>
                    </>
                  )}
                </span>
              </div>
            </section>

            {/* Code Diff, of shifts that ran in earlier versions; now it is in the draft pull request */}
            {task.diffText && (
              <section>
                <h2 className="font-title mb-3 text-sm font-semibold text-ink">
                  Single-File Code Diff
                </h2>
                <DiffViewer diffText={task.diffText} filePath={task.filePath} />
              </section>
            )}

            {/* Test Output & Nested Trace Tree */}
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="surface p-5">
                <h2 className="font-title mb-3 text-sm font-semibold text-ink">
                  Test Output
                </h2>
                <pre className="rounded max-h-72 overflow-auto border border-line bg-page p-3 tabular-nums text-xs text-soft">
                  {task.testOutput || 'No test output recorded.'}
                </pre>
              </section>

              <section className="surface p-5">
                <h2 className="font-title mb-4 text-sm font-semibold text-ink">
                  Nested Execution Trace
                </h2>
                <TraceTree nodes={task.trace} />
              </section>
            </div>
          </div>
        )}
      </StatePanel>
    </div>
  );
};
