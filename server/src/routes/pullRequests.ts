import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { normalizeRules } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, pullRequests, repositories } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { closeGitHubPullRequest, fetchGitHubPullRequestStatus } from '../services/github.js';

export function registerPullRequestRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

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

  app.post('/api/pull-requests/:id/sync', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const prRows = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.id, id), eq(pullRequests.userId, request.auth!.userId)))
      .limit(1);
    const pr = prRows[0];
    if (!pr || !pr.githubPrNumber) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }

    const repoRows = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, pr.repositoryId))
      .limit(1);
    const repo = repoRows[0];

    const ghCred = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'github_oauth'),
        ),
      )
      .limit(1);

    if (!repo || !ghCred[0]) {
      return reply.status(400).send({ error: 'GitHub credentials missing.' });
    }

    let nextStatus: Awaited<ReturnType<typeof fetchGitHubPullRequestStatus>>;
    try {
      nextStatus = await fetchGitHubPullRequestStatus(
        decryptSecret(ghCred[0]),
        repo.githubOwner,
        repo.githubName,
        pr.githubPrNumber,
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

    const prRows = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.id, id), eq(pullRequests.userId, request.auth!.userId)))
      .limit(1);
    const pr = prRows[0];
    if (!pr) {
      return reply.status(404).send({ error: 'Pull request not found.' });
    }

    const [repo] = await db
      .select()
      .from(repositories)
      .where(eq(repositories.id, pr.repositoryId))
      .limit(1);
    const [ghCred] = await db
      .select()
      .from(encryptedCredentials)
      .where(
        and(
          eq(encryptedCredentials.userId, request.auth!.userId),
          eq(encryptedCredentials.kind, 'github_oauth'),
        ),
      )
      .limit(1);
    if (repo && ghCred && pr.githubPrNumber) {
      try {
        await closeGitHubPullRequest(decryptSecret(ghCred), repo.githubOwner, repo.githubName, pr.githubPrNumber);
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
