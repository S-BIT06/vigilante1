import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { normalizeRules } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, pullRequests, repositories, shiftTasks } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { closeGitHubPullRequest, fetchGitHubFileDiff, fetchGitHubPullRequestStatus } from '../services/github.js';

export function registerPullRequestRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  /** A pull request of this person with its repository, and their GitHub token when there is one. */
  async function access(id: string, userId: string) {
    const [pr] = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.id, id), eq(pullRequests.userId, userId)))
      .limit(1);
    if (!pr) return null;
    const [repo] = await db.select().from(repositories).where(eq(repositories.id, pr.repositoryId)).limit(1);
    const [key] = await db
      .select()
      .from(encryptedCredentials)
      .where(and(eq(encryptedCredentials.userId, userId), eq(encryptedCredentials.kind, 'github_oauth')))
      .limit(1);
    return { pr, repo, token: key ? decryptSecret(key) : null };
  }

  app.get('/api/pull-requests', { preHandler: [requireAuth] }, async (request, reply) => {
    const statusFilter = (request.query as { status?: string }).status;
    const rows = await db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.userId, request.auth!.userId))
      .orderBy(desc(pullRequests.createdAt));

    const filtered = statusFilter && statusFilter !== 'all'
      ? rows.filter((r) => r.status === statusFilter)
      : rows;

    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.userId, request.auth!.userId));
    const repoMap = new Map(repoRows.map((r) => [r.id, r]));

    return reply.send({
      pullRequests: filtered.map((pr) => ({
        ...pr,
        repoFullName: repoMap.get(pr.repositoryId)?.fullName ?? '',
        evidence: JSON.parse(pr.evidenceJson),
      })),
    });
  });

  // The change itself, for the dashboard and the task page. GitHub is asked once: a finished fix does not change any more.
  app.get('/api/pull-requests/:id/changes', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const found = await access(id, request.auth!.userId);
    if (!found) return reply.status(404).send({ error: 'Pull request not found.' });
    const { pr, repo, token } = found;
    const [task] = await db.select().from(shiftTasks).where(eq(shiftTasks.id, pr.taskId)).limit(1);
    if (!task || !repo) return reply.send({ diff: null });
    if (task.diffText) return reply.send({ diff: task.diffText });
    if (!token || !pr.githubPrNumber) return reply.send({ diff: null });
    try {
      const diff = await fetchGitHubFileDiff(token, repo.githubOwner, repo.githubName, pr.githubPrNumber, task.filePath);
      if (diff) await db.update(shiftTasks).set({ diffText: diff }).where(eq(shiftTasks.id, task.id));
      return reply.send({ diff });
    } catch (err) {
      return reply.status(502).send({ error: err instanceof Error ? err.message : 'GitHub cannot be reached.' });
    }
  });

  app.post('/api/pull-requests/:id/sync', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const found = await access(id, request.auth!.userId);
    if (!found?.pr.githubPrNumber) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }
    const { pr, repo, token } = found;
    if (!repo || !token) {
      return reply.status(400).send({ error: 'GitHub credentials missing.' });
    }

    let nextStatus: Awaited<ReturnType<typeof fetchGitHubPullRequestStatus>>;
    try {
      nextStatus = await fetchGitHubPullRequestStatus(
        token,
        repo.githubOwner,
        repo.githubName,
        found.pr.githubPrNumber,
      );
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : 'GitHub cannot be reached.',
      });
    }

    if (pr.status !== 'rejected') {
      await db
        .update(pullRequests)
        .set({ status: nextStatus, updatedAt: new Date().toISOString() })
        .where(eq(pullRequests.id, id));
    }

    return reply.send({ status: pr.status === 'rejected' ? 'rejected' : nextStatus });
  });

  // Closes the pull request on GitHub, so its place is free again, and stops proposing its rules on that repository
  app.post('/api/pull-requests/:id/reject', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const reason = ((request.body as { reason?: string; ruleToSuppress?: string })?.reason || '').trim();
    const ruleToSuppress = (request.body as { ruleToSuppress?: string })?.ruleToSuppress?.trim();

    if (!reason) {
      return reply.status(400).send({ error: 'Please provide a rejection reason.' });
    }

    const found = await access(id, request.auth!.userId);
    if (!found) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }
    const { pr, repo, token } = found;
    if (repo && token && pr.githubPrNumber) {
      try {
        await closeGitHubPullRequest(token, repo.githubOwner, repo.githubName, pr.githubPrNumber);
      } catch (err) {
        return reply.status(502).send({
          error: err instanceof Error ? err.message : 'GitHub did not close the pull request.',
        });
      }
    }

    const now = new Date().toISOString();
    await db
      .update(pullRequests)
      .set({ status: 'rejected', rejectionReason: reason, updatedAt: now })
      .where(eq(pullRequests.id, id));

    if (repo) {
      const existingAllowed = normalizeRules(JSON.parse(repo.allowedRulesJson) as string[]);
      const existingRejected = JSON.parse(repo.rejectedPatternsJson) as string[];

      const titleRules = pr.title.match(/fix\(([^)]+)\)/)?.[1].split(', ');
      const suppressed = normalizeRules(ruleToSuppress ? [ruleToSuppress] : (titleRules ?? []));
      const nextAllowed = existingAllowed.filter((rule) => !suppressed.includes(rule));
      const nextRejected = [
        ...new Set([...existingRejected, `${suppressed.join(', ') || pr.title}: ${reason}`]),
      ];

      await db
        .update(repositories)
        .set({
          allowedRulesJson: JSON.stringify(nextAllowed),
          rejectedPatternsJson: JSON.stringify(nextRejected),
          updatedAt: now,
        })
        .where(eq(repositories.id, repo.id));
    }

    return reply.send({ ok: true, status: 'rejected' });
  });
}
