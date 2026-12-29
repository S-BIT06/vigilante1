import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { updatePreferencesSchema } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { notificationPreferences, notifications, users } from '../db/schema.js';
import { makeRequireAuth } from '../security/authMiddleware.js';

const HELP_ARTICLES = [
  {
    id: 'connect-github',
    title: 'Connecting GitHub',
    category: 'Setup',
    body: 'Connect GitHub under Repositories, with your login or with an access token. Then connect as many repositories as you like. Each one has its own branch and rules.',
  },
  {
    id: 'sonarqube-token',
    title: 'Connecting SonarQube Cloud',
    category: 'Setup',
    body: 'Create a SonarQube Cloud user token and paste it alongside your project key. Your server scans each fix as a draft pull request and keeps it only when SonarQube accepts it and the issue is gone.',
  },
  {
    id: 'night-shift-safety',
    title: 'What Vigilante never does',
    category: 'Safety',
    body: 'Vigilante fixes at most one file per task, tries at most twice, keeps its keys out of your tests, and opens drafts only. It never merges a pull request.',
  },
  {
    id: 'stop-safely',
    title: 'Stopping a shift, and restarts',
    category: 'Night Shifts',
    body: 'Shifts run on your server, so you can turn off your PC. "Stop the shift" lets the server finish the step it is on. If the server crashes or restarts, it goes on from the last finished step.',
  },
  {
    id: 'developer-mode',
    title: 'Developer mode',
    category: 'Advanced',
    body: 'Turn it on in the settings. It shows what each model costs and how well each rule works. Shifts use the models signed in on your server.',
  },
];

export function registerSettingsRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/notifications', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, request.auth!.userId))
      .orderBy(desc(notifications.createdAt))
      .limit(30);

    return reply.send({
      notifications: rows,
      unreadCount: rows.filter((n) => !n.readAt).length,
    });
  });

  app.post('/api/notifications/:id/read', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await db
      .update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, request.auth!.userId)));
    return reply.send({ ok: true });
  });

  app.post('/api/notifications/read-all', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(notifications)
      .set({ readAt: new Date().toISOString() })
      .where(eq(notifications.userId, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.get('/api/settings/preferences', { preHandler: [requireAuth] }, async (request, reply) => {
    const rows = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, request.auth!.userId))
      .limit(1);

    const prefs = rows[0] ?? {
      userId: request.auth!.userId,
      emailNightFinished: true,
      emailNeedsYou: true,
      emailBudgetReached: true,
      updatedAt: new Date().toISOString(),
    };

    return reply.send({ preferences: prefs });
  });

  app.put('/api/settings/preferences', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = updatePreferencesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues[0]?.message || 'Invalid settings.',
      });
    }
    const body = parsed.data;

    const now = new Date().toISOString();

    if (body.displayName || body.defaultGithubOwner) {
      await db
        .update(users)
        .set({
          displayName: body.displayName || request.auth!.user.displayName,
          defaultGithubOwner:
            body.defaultGithubOwner || request.auth!.user.defaultGithubOwner,
        })
        .where(eq(users.id, request.auth!.userId));
    }

    const existing = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, request.auth!.userId))
      .limit(1);

    if (existing.length === 0) {
      await db.insert(notificationPreferences).values({
        userId: request.auth!.userId,
        emailNightFinished: body.emailNightFinished ?? true,
        emailNeedsYou: body.emailNeedsYou ?? true,
        emailBudgetReached: body.emailBudgetReached ?? true,
        updatedAt: now,
      });
    } else {
      await db
        .update(notificationPreferences)
        .set({
          emailNightFinished: body.emailNightFinished ?? existing[0].emailNightFinished,
          emailNeedsYou: body.emailNeedsYou ?? existing[0].emailNeedsYou,
          emailBudgetReached: body.emailBudgetReached ?? existing[0].emailBudgetReached,
          updatedAt: now,
        })
        .where(eq(notificationPreferences.userId, request.auth!.userId));
    }

    const updated = (
      await db
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, request.auth!.userId))
        .limit(1)
    )[0];

    return reply.send({ preferences: updated });
  });

  app.post('/api/settings/tour-complete', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(users)
      .set({ tourCompletedAt: new Date().toISOString() })
      .where(eq(users.id, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.post('/api/settings/tour-reset', { preHandler: [requireAuth] }, async (request, reply) => {
    await db
      .update(users)
      .set({ tourCompletedAt: null })
      .where(eq(users.id, request.auth!.userId));
    return reply.send({ ok: true });
  });

  app.get('/api/help/search', async (request, reply) => {
    const q = ((request.query as { q?: string }).q || '').trim().toLowerCase();
    const articles = q
      ? HELP_ARTICLES.filter(
          (a) =>
            a.title.toLowerCase().includes(q) ||
            a.category.toLowerCase().includes(q) ||
            a.body.toLowerCase().includes(q),
        )
      : HELP_ARTICLES;
    return reply.send({ articles });
  });
}
