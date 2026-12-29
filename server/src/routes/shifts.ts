import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { startShiftSchema } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { nightShifts, repositories, shiftEvents, shiftTasks, workers } from '../db/schema.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import {
  connectionFor,
  forbiddenRules,
  previewShift,
  ShiftBlocked,
  shiftWarnings,
  startEngineShift,
  stopEngineShift,
  type ShiftPreview,
} from '../services/engineShifts.js';
import { shiftEventBus } from '../services/eventBus.js';
import { savedStage, type ShiftMirror } from '../services/shiftMirror.js';
import { finishShiftReport } from '../services/shiftReports.js';

function countsOf({ analysed, found, qualifying, files, notAllowed }: ShiftPreview) {
  return { analysed, found, qualifying, files: files.length, notAllowed };
}

/** A dry run changes nothing: it is saved as an ended shift that lists what would be fixed. */
async function saveDryRun(
  db: VigilanteDb,
  shift: { userId: string; repositoryId: string; configJson: string },
  preview: ShiftPreview,
): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(nightShifts).values({
    ...shift,
    id,
    status: 'completed',
    isDryRun: true,
    startedAt: now,
    endsAt: now,
    completedAt: now,
    createdAt: now,
  });
  for (const { file, issues } of preview.files) {
    await db.insert(shiftTasks).values({
      id: crypto.randomUUID(),
      shiftId: id,
      userId: shift.userId,
      repositoryId: shift.repositoryId,
      sonarIssueKey: issues.map((issue) => issue.key).join(','),
      sonarRule: [...new Set(issues.map((issue) => issue.rule))].join(', '),
      sonarMessage: [...new Set(issues.map((issue) => issue.message))].join(', '),
      filePath: file,
      lineNumber: issues[0]?.line ?? 1,
      status: 'skipped',
      failureReason: 'Dry run: this would be fixed. Nothing was changed.',
      userActionHint: 'Start a night shift to fix it.',
      createdAt: now,
      updatedAt: now,
    });
  }
  await db.insert(shiftEvents).values({
    id: crypto.randomUUID(),
    shiftId: id,
    userId: shift.userId,
    eventType: 'info',
    title: 'Dry run finished',
    detail: preview.analysed
      ? `${preview.qualifying} issue(s) in ${preview.files.length} file(s) would be fixed. Nothing was changed.`
      : 'SonarQube has not scanned this repository yet. The first night shift scans it before fixing anything.',
    createdAt: now,
  });
  await finishShiftReport(db, id);
  return id;
}

export function registerShiftRoutes(
  app: FastifyInstance,
  db: VigilanteDb,
  mirror: ShiftMirror,
) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/shifts', { preHandler: [requireAuth] }, async (request, reply) => {
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(eq(nightShifts.userId, request.auth!.userId))
      .orderBy(desc(nightShifts.createdAt))
      .limit(25);

    const workerRows = await db.select().from(workers);

    const enriched = await Promise.all(
      shiftRows.map(async (shift) => {
        const tasks = await db
          .select()
          .from(shiftTasks)
          .where(eq(shiftTasks.shiftId, shift.id));
        const repoRows = await db
          .select()
          .from(repositories)
          .where(eq(repositories.id, shift.repositoryId))
          .limit(1);
        return {
          ...shift,
          config: JSON.parse(shift.configJson),
          repoFullName: repoRows[0]?.fullName ?? 'Unknown repository',
          branch: repoRows[0]?.selectedBranch ?? 'main',
          taskCounts: {
            total: tasks.length,
            queued: tasks.filter((t) => t.status === 'queued').length,
            fixing: tasks.filter((t) => t.status === 'fixing').length,
            verifying: tasks.filter((t) => t.status === 'verifying').length,
            done: tasks.filter((t) => t.status === 'done').length,
            skipped: tasks.filter((t) => t.status === 'skipped').length,
            needsYou: tasks.filter((t) => t.status === 'needs_you').length,
          },
        };
      }),
    );

    return reply.send({ shifts: enriched, workers: workerRows });
  });

  app.post('/api/shifts', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = startShiftSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message || 'Invalid night shift configuration.',
      });
    }

    const body = parsed.data;
    const repoRows = await db
      .select()
      .from(repositories)
      .where(
        and(eq(repositories.id, body.repositoryId), eq(repositories.userId, request.auth!.userId)),
      )
      .limit(1);
    const repo = repoRows[0];
    if (!repo) {
      return reply.status(404).send({ error: 'Repository not found.' });
    }

    const activeRows = await db
      .select()
      .from(nightShifts)
      .where(
        and(eq(nightShifts.repositoryId, repo.id), inArray(nightShifts.status, ['running', 'pausing'])),
      )
      .limit(1);
    if (!body.isDryRun && activeRows.length > 0) {
      return reply.status(409).send({
        error: `A night shift is already running on ${repo.fullName}. Stop it safely before starting another.`,
      });
    }

    const choices = { allowedRules: body.allowedRules, excludedFiles: body.excludedFiles };
    try {
      const forbidden = await forbiddenRules(body.allowedRules);
      if (forbidden.length > 0) {
        return reply.status(400).send({
          error: `Vigilante never fixes ${forbidden.join(', ')} on its own. Remove it to start.`,
        });
      }
      const connection = await connectionFor(db, repo);
      const preview = await previewShift(connection, choices);
      const shift = {
        userId: request.auth!.userId,
        repositoryId: repo.id,
        configJson: JSON.stringify(body),
      };
      if (body.isDryRun) {
        const shiftId = await saveDryRun(db, shift, preview);
        return reply.status(201).send({ shiftId, preview: countsOf(preview) });
      }

      const warnings = await shiftWarnings(preview);
      if (warnings.length > 0 && !body.force) {
        return reply.status(409).send({
          error: warnings.join(' '),
          code: 'confirm_start',
          warnings,
          preview: countsOf(preview),
        });
      }

      const mainJobId = await startEngineShift({
        connection,
        choices,
        windowMinutes: body.windowMinutes,
        budgetLimitUsd: body.budgetLimitUsd,
        maxPullRequests: body.maxPullRequests,
      });
      const now = new Date();
      const shiftId = crypto.randomUUID();
      await db.insert(nightShifts).values({
        ...shift,
        id: shiftId,
        status: 'running',
        startedAt: now.toISOString(),
        endsAt: new Date(now.getTime() + body.windowMinutes * 60 * 1000).toISOString(),
        mainJobId,
        createdAt: now.toISOString(),
      });
      // The next shift on this repository starts from the same choices.
      await db
        .update(repositories)
        .set({
          allowedRulesJson: JSON.stringify(body.allowedRules),
          excludedPathsJson: JSON.stringify(body.excludedFiles),
          sonarProjectKey: connection.sonarProjectKey,
          sonarOrg: connection.sonarOrganization,
          updatedAt: now.toISOString(),
        })
        .where(eq(repositories.id, repo.id));
      return reply.status(201).send({ shiftId, preview: countsOf(preview) });
    } catch (err) {
      if (err instanceof ShiftBlocked) return reply.status(err.status).send({ error: err.message });
      throw err;
    }
  });

  app.get('/api/shifts/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, id), eq(nightShifts.userId, request.auth!.userId)))
      .limit(1);
    const shift = shiftRows[0];
    if (!shift) {
      return reply.status(404).send({ error: 'Night shift not found.' });
    }

    const tasks = await db
      .select()
      .from(shiftTasks)
      .where(and(eq(shiftTasks.shiftId, id), eq(shiftTasks.userId, request.auth!.userId)));
    const events = await db
      .select()
      .from(shiftEvents)
      .where(and(eq(shiftEvents.shiftId, id), eq(shiftEvents.userId, request.auth!.userId)))
      .orderBy(desc(shiftEvents.createdAt));
    const workerRows = await db.select().from(workers);
    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, shift.repositoryId))
      .limit(1);

    return reply.send({
      shift: {
        ...shift,
        config: JSON.parse(shift.configJson),
        repoFullName: repoRows[0]?.fullName ?? '',
        branch: repoRows[0]?.selectedBranch ?? 'main',
      },
      tasks: tasks.map((task) => ({ ...task, stage: savedStage(task) })),
      events,
      workers: workerRows,
    });
  });

  app.post('/api/shifts/:id/stop-safely', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, id), eq(nightShifts.userId, request.auth!.userId)))
      .limit(1);
    const shift = shiftRows[0];
    if (!shift?.mainJobId || !['running', 'pausing'].includes(shift.status)) {
      return reply.status(404).send({ error: 'Active shift not found.' });
    }
    try {
      await stopEngineShift(shift.mainJobId);
    } catch (err) {
      if (err instanceof ShiftBlocked) return reply.status(err.status).send({ error: err.message });
      throw err;
    }
    const stopRequestedAt = new Date().toISOString();
    await db.update(nightShifts).set({ status: 'pausing', stopRequestedAt }).where(eq(nightShifts.id, id));
    shiftEventBus.emit(id, 'shift_update', { status: 'pausing', stopRequestedAt });
    void mirror.sync().catch(() => undefined);
    return reply.send({ ok: true, status: 'pausing' });
  });

  app.get('/api/shifts/:id/tasks/:taskId', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id, taskId } = request.params as { id: string; taskId: string };
    const rows = await db
      .select()
      .from(shiftTasks)
      .where(
        and(
          eq(shiftTasks.id, taskId),
          eq(shiftTasks.shiftId, id),
          eq(shiftTasks.userId, request.auth!.userId),
        ),
      )
      .limit(1);
    const task = rows[0];
    if (!task) {
      return reply.status(404).send({ error: 'Task not found.' });
    }
    return reply.send({
      task: {
        ...task,
        trace: JSON.parse(task.traceJson || '[]'),
      },
    });
  });

  app.get('/api/shifts/:id/stream', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shiftRows = await db
      .select()
      .from(nightShifts)
      .where(and(eq(nightShifts.id, id), eq(nightShifts.userId, request.auth!.userId)))
      .limit(1);
    if (!shiftRows[0]) {
      return reply.status(404).send({ error: 'Night shift not found.' });
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const lastEventHeader = request.headers['last-event-id'];
    const lastSeq = typeof lastEventHeader === 'string' ? Number(lastEventHeader) || 0 : 0;

    for (const missed of shiftEventBus.getEventsSince(id, lastSeq)) {
      reply.raw.write(`id: ${missed.seq}\nevent: ${missed.type}\ndata: ${JSON.stringify(missed)}\n\n`);
    }

    const unsubscribe = shiftEventBus.subscribe(id, (evt) => {
      reply.raw.write(`id: ${evt.seq}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    });

    const ping = setInterval(() => {
      reply.raw.write(`event: ping\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    }, 15_000);

    request.raw.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });

    return reply;
  });
}
