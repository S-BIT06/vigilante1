import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { VigilanteDb } from '../db/index.js';
import { morningReports, nightShifts, pullRequests, shiftEvents, shiftTasks, workers } from '../db/schema.js';
import { shiftEventBus } from './eventBus.js';
import { enginePool } from './mainEngineBridge.js';
import { finishShiftReport, notifyUser } from './shiftReports.js';
import { describeEvent, explainReason, type EngineEvent, type TimelineEntry } from './shiftTimeline.js';

/**
 * Shifts run on the server and are recorded in its PostgreSQL database. This copies their progress
 * into the app's own database, where the pages, reports and notifications read it. It only reads
 * from the server, so closing the app never affects a shift; it catches up when it starts again.
 */

const POLL_MS = 5000;

type ShiftRow = typeof nightShifts.$inferSelect;
type TaskRow = typeof shiftTasks.$inferSelect;
type TaskStatus = 'queued' | 'fixing' | 'verifying' | 'done' | 'skipped' | 'needs_you';

interface EngineJob {
  status: string;
  stop_reason: string | null;
  busy: boolean;
}

interface EngineTask {
  id: string;
  file: string;
  status: string;
  step: string | null;
  owner: string | null;
  claims: number;
  attempts: number;
  branch: string | null;
  pr_url: string | null;
  tokens: number;
  cost_usd: string;
  reason: string | null;
  error: string | null;
  tested: boolean | null;
  updated_at: Date;
  issues: Array<{ key: string; rule: string; message: string; line: number }>;
}

interface TraceStep {
  step: string;
  status: 'running' | 'passed' | 'failed';
  detail: string;
  at: string;
}

function taskStatus({ status, step }: EngineTask): TaskStatus {
  if (status === 'running') return step === null || step === 'fixing' ? 'fixing' : 'verifying';
  return status === 'needs_human' ? 'needs_you' : (status as TaskStatus);
}

/** Where the worker is with a file: its own checks and SonarQube's are one status, but two places on the dashboard. */
export type TaskStage = 'fixing' | 'testing' | 'checking';
const SONAR_STEPS = ['analysis', 'gate', 'no_new_issues'];

function stageOf(status: TaskStatus, events: EngineEvent[], before: TaskStage | null): TaskStage | null {
  if (status === 'fixing') return 'fixing';
  if (status !== 'verifying') return null;
  const last = events.filter((event) => event.kind === 'verify_step').at(-1);
  if (last) return SONAR_STEPS.includes(String(last.detail.step)) ? 'checking' : 'testing';
  return before === 'checking' ? 'checking' : 'testing';
}

export function savedStage(task: { checkpointStateJson: string }): TaskStage | null {
  return (JSON.parse(task.checkpointStateJson) as { stage?: TaskStage }).stage ?? null;
}

function traceStatus(type: TimelineEntry['type']): TraceStep['status'] {
  if (type === 'verification' || type === 'pr_opened') return 'passed';
  return type === 'retry' || type === 'rejection' || type === 'error' ? 'failed' : 'running';
}

/** One id per task of the server, so copying twice never makes a second row. */
function taskIdOf(shiftId: string, engineTaskId: string): string {
  return `${shiftId}-t${engineTaskId}`;
}

function unique(values: string[]): string {
  return [...new Set(values)].join(', ');
}

function taskFields(task: EngineTask, trace: TraceStep[], model: string | null) {
  const status = taskStatus(task);
  const started = task.claims > 0;
  const stopped = status === 'needs_you' || status === 'skipped' ? explainReason(task.reason, task.error) : null;
  return {
    sonarIssueKey: task.issues.map((issue) => issue.key).join(','),
    sonarRule: unique(task.issues.map((issue) => issue.rule)),
    sonarMessage: unique(task.issues.map((issue) => issue.message)),
    filePath: task.file,
    lineNumber: task.issues[0]?.line ?? 1,
    status,
    // The server counts tries that failed; the one under way or accepted comes on top.
    attemptCount: started && ['fixing', 'verifying', 'done'].includes(status) ? task.attempts + 1 : task.attempts,
    crashRecoveryCount: Math.max(0, task.claims - 1),
    assignedWorkerId: task.owner,
    modelUsed: model,
    tokensUsed: task.tokens,
    costUsd: Number(task.cost_usd),
    testOutput: task.tested === null ? null : task.tested ? 'The tests that cover this file passed.' : 'No test covers this file. The project still builds.',
    qualityGateStatus: status === 'done' ? 'OK' : null,
    issueGone: status === 'done',
    failureReason: stopped?.why ?? null,
    userActionHint: stopped?.next ?? null,
    traceJson: JSON.stringify(trace),
    updatedAt: task.updated_at.toISOString(),
  };
}

function finalStatus(job: EngineJob, tasks: EngineTask[]): 'paused' | 'needs_you' | 'completed' {
  if (job.stop_reason === 'user_safe_stop' || job.stop_reason === 'manual') return 'paused';
  if (tasks.some((task) => task.status === 'needs_human')) return 'needs_you';
  return job.stop_reason === 'budget' ? 'paused' : 'completed';
}

export class ShiftMirror {
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;

  constructor(private db: VigilanteDb) {}

  start(): void {
    if (this.timer) return;
    const tick = () => {
      this.sync().catch((err) => console.error('[Mirror] The server could not be read:', err instanceof Error ? err.message : err));
    };
    this.timer = setInterval(tick, POLL_MS);
    tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.pass?.catch(() => undefined);
  }

  /** Copies what changed since the last pass. A pass that is still busy is joined, not repeated. */
  sync(): Promise<void> {
    this.pass ??= this.runPass().finally(() => {
      this.pass = null;
    });
    return this.pass;
  }

  /** Shifts of versions that ran them inside the app: nothing works on them any more. */
  async closeLocalShifts(): Promise<void> {
    await this.db
      .update(nightShifts)
      .set({
        status: 'cancelled',
        completedAt: new Date().toISOString(),
        errorSummary: 'Shifts now run on your server. Start this one again.',
      })
      .where(and(inArray(nightShifts.status, ['running', 'pausing']), isNull(nightShifts.mainJobId)));
  }

  private async runPass(): Promise<void> {
    const pool = enginePool();
    if (!pool) return;
    const active = await this.db
      .select()
      .from(nightShifts)
      .where(and(inArray(nightShifts.status, ['running', 'pausing']), isNotNull(nightShifts.mainJobId)));
    // One shift that cannot be copied must not hold up the others
    let failure: unknown = null;
    for (const step of [
      ...active.map((shift) => () => this.copyShift(pool, shift)),
      () => this.copyWorkers(pool),
      () => this.finishReports(),
    ]) {
      try {
        await step();
      } catch (err) {
        failure ??= err;
      }
    }
    if (failure) throw failure;
  }

  /** Ended shifts without a report: the app was closed between the two. */
  private async finishReports(): Promise<void> {
    const unfinished = await this.db
      .select({ id: nightShifts.id })
      .from(nightShifts)
      .leftJoin(morningReports, eq(morningReports.shiftId, nightShifts.id))
      .where(and(isNotNull(nightShifts.mainJobId), isNotNull(nightShifts.completedAt), isNull(morningReports.id)));
    for (const shift of unfinished) await finishShiftReport(this.db, shift.id);
  }

  private async copyShift(pool: Pool, shift: ShiftRow): Promise<void> {
    const { rows: jobs } = await pool.query<EngineJob>(
      `SELECT status, stop_reason,
         EXISTS (SELECT 1 FROM tasks WHERE job_id = jobs.id AND status = 'running' AND alive_until > now()) AS busy
       FROM jobs WHERE id = $1`,
      [shift.mainJobId],
    );
    const job = jobs[0];
    if (!job) {
      await this.endShift(shift, 'failed', 'The server no longer knows this shift.');
      return;
    }
    // Events first: a task row read later is never older than its last event.
    const { rows: events } = await pool.query<EngineEvent>(
      `SELECT id::text, task_id::text, kind, worker, detail, at FROM events WHERE job_id = $1 AND id > $2 ORDER BY id`,
      [shift.mainJobId, shift.checkpointSeq],
    );
    const { rows: tasks } = await pool.query<EngineTask>(
      `SELECT t.id::text, t.file, t.status, t.step, t.owner, t.claims, t.attempts, t.branch, t.pr_url, t.tokens,
              t.cost_usd, t.reason, t.error, t.tested, t.updated_at,
              COALESCE(json_agg(json_build_object('key', i.issue_key, 'rule', i.rule, 'message', i.message, 'line', i.line)
                ORDER BY i.line, i.issue_key) FILTER (WHERE i.issue_key IS NOT NULL), '[]') AS issues
       FROM tasks t LEFT JOIN task_issues i ON i.task_id = t.id AND NOT i.deferred
       WHERE t.job_id = $1 GROUP BY t.id ORDER BY t.id`,
      [shift.mainJobId],
    );

    await this.copyTasks(shift, tasks, events);
    await this.copyEvents(shift, tasks, events);
    await this.copySpend(shift, tasks, events);
    const ended = job.status === 'stopped' || job.status === 'finished';
    if (!ended || job.busy) return;
    await this.endShift(shift, finalStatus(job, tasks), null);
    if (job.stop_reason === 'budget') {
      await notifyUser(this.db, {
        userId: shift.userId,
        shiftId: shift.id,
        kind: 'budget_reached',
        title: 'Night shift budget reached',
        body: 'Vigilante stopped because the model budget of this shift is used up.',
      });
    }
  }

  private async copyTasks(shift: ShiftRow, tasks: EngineTask[], events: EngineEvent[]): Promise<void> {
    const saved = new Map<string, TaskRow>(
      (await this.db.select().from(shiftTasks).where(eq(shiftTasks.shiftId, shift.id))).map((row) => [row.id, row]),
    );
    for (const task of tasks) {
      const id = taskIdOf(shift.id, task.id);
      const before = saved.get(id);
      const own = events.filter((event) => event.task_id === task.id);
      if (before && own.length === 0 && before.updatedAt === task.updated_at.toISOString()) continue;

      const known = (before ? JSON.parse(before.traceJson) : []) as TraceStep[];
      const fresh = this.traceSteps(own, task.file).filter((step) => !known.some((k) => k.at === step.at && k.step === step.step));
      const trace = [...known, ...fresh];
      const lastRun = own.filter((event) => event.kind === 'tirion_run').at(-1);
      const fields = taskFields(task, trace, (lastRun?.detail.model as string | undefined) ?? before?.modelUsed ?? null);
      const prId = task.status === 'done' && task.pr_url ? await this.savePullRequest(shift, id, task) : null;
      const stageBefore = before ? savedStage(before) : null;
      const stage = stageOf(fields.status, own, stageBefore);
      const row = { ...fields, prId, checkpointStateJson: JSON.stringify(stage ? { stage } : {}) };
      await this.db
        .insert(shiftTasks)
        .values({ id, shiftId: shift.id, userId: shift.userId, repositoryId: shift.repositoryId, createdAt: fields.updatedAt, ...row })
        .onConflictDoUpdate({ target: shiftTasks.id, set: row });
      if (before?.status !== fields.status || stageBefore !== stage) {
        shiftEventBus.emit(shift.id, 'task_update', { taskId: id, status: fields.status, stage, attemptCount: fields.attemptCount });
      }
    }
  }

  private traceSteps(events: EngineEvent[], file: string): TraceStep[] {
    return events.flatMap((event) => {
      const entry = describeEvent(event, file);
      return entry ? [{ step: entry.title, status: traceStatus(entry.type), detail: entry.detail, at: event.at.toISOString() }] : [];
    });
  }

  private async savePullRequest(shift: ShiftRow, taskId: string, task: EngineTask): Promise<string> {
    const [existing] = await this.db.select().from(pullRequests).where(eq(pullRequests.taskId, taskId)).limit(1);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const tested = task.tested === true;
    await this.db.insert(pullRequests).values({
      id,
      userId: shift.userId,
      repositoryId: shift.repositoryId,
      shiftId: shift.id,
      taskId,
      githubPrNumber: Number(task.pr_url?.split('/').at(-1)) || null,
      githubUrl: task.pr_url,
      branchName: task.branch ?? '',
      title: `fix(${unique(task.issues.map((issue) => issue.rule))}): ${task.file}`,
      status: 'ready',
      evidenceJson: JSON.stringify({
        whatChanged: unique(task.issues.map((issue) => issue.message)),
        whySafe: `Only ${task.file} was changed. ${tested ? 'The tests that cover it passed' : 'No test covers it, so check it with care. The project still builds'}, and SonarQube accepted the pull request.`,
        testsPassed: tested,
        untested: !tested,
        qualityGate: 'OK',
        issueGone: true,
      }),
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  private async copyEvents(shift: ShiftRow, tasks: EngineTask[], events: EngineEvent[]): Promise<void> {
    const files = new Map(tasks.map((task) => [task.id, task.file]));
    for (const event of events) {
      const entry = describeEvent(event, files.get(event.task_id ?? '') ?? 'a file');
      if (!entry) continue;
      const row = {
        id: `${shift.id}-e${event.id}`,
        shiftId: shift.id,
        taskId: event.task_id ? taskIdOf(shift.id, event.task_id) : null,
        eventType: entry.type,
        title: entry.title,
        detail: entry.detail,
        createdAt: event.at.toISOString(),
      };
      await this.db.insert(shiftEvents).values({ ...row, userId: shift.userId }).onConflictDoNothing();
      shiftEventBus.emit(shift.id, 'timeline_event', row);
    }
  }

  private async copySpend(shift: ShiftRow, tasks: EngineTask[], events: EngineEvent[]): Promise<void> {
    await this.db
      .update(nightShifts)
      .set({
        budgetSpentUsd: Number(tasks.reduce((sum, task) => sum + Number(task.cost_usd), 0).toFixed(6)),
        tokensUsed: tasks.reduce((sum, task) => sum + task.tokens, 0),
        // The last event copied. Written after the events, so a crash in between copies them again and loses none.
        checkpointSeq: Number(events.at(-1)?.id ?? shift.checkpointSeq),
      })
      .where(eq(nightShifts.id, shift.id));
  }

  private async endShift(shift: ShiftRow, status: string, errorSummary: string | null): Promise<void> {
    const completedAt = new Date().toISOString();
    await this.db.update(nightShifts).set({ status, completedAt, errorSummary }).where(eq(nightShifts.id, shift.id));
    await finishShiftReport(this.db, shift.id);
    shiftEventBus.emit(shift.id, 'shift_update', { status, completedAt });
  }

  /** One row per worker. After a crash a worker can hold two leases for a while: the old one runs out, the newest counts. */
  private async copyWorkers(pool: Pool): Promise<void> {
    const { rows } = await pool.query<{ id: string; last_seen: Date; online: boolean; task_id: string | null; job_id: string | null }>(
      `SELECT DISTINCT ON (w.id) w.id, w.last_seen, w.last_seen > now() - interval '60 seconds' AS online, t.id::text AS task_id, t.job_id::text
       FROM workers w LEFT JOIN tasks t ON t.owner = w.id AND t.status = 'running' AND t.alive_until > now()
       ORDER BY w.id, t.alive_until DESC NULLS LAST`,
    );
    const jobs = [...new Set(rows.flatMap((row) => (row.job_id ? [row.job_id] : [])))];
    const shifts = jobs.length > 0 ? await this.db.select().from(nightShifts).where(inArray(nightShifts.mainJobId, jobs)) : [];
    const current = rows.map((row) => {
      const shift = shifts.find((s) => s.mainJobId === row.job_id);
      return {
        id: row.id,
        slotName: row.id,
        status: !row.online ? 'offline' : row.task_id ? 'busy' : 'online',
        currentShiftId: shift?.id ?? null,
        currentTaskId: shift && row.task_id ? taskIdOf(shift.id, row.task_id) : null,
        lastHeartbeatAt: row.last_seen.toISOString(),
      };
    });
    this.db.transaction((tx) => {
      tx.delete(workers).run();
      if (current.length > 0) tx.insert(workers).values(current).run();
    });
  }
}
