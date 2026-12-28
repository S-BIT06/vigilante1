import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import type { VigilanteDb } from '../db/index.js';
import {
  morningReports,
  nightShifts,
  notificationPreferences,
  notifications,
  pullRequests,
  repositories,
  shiftTasks,
  users,
} from '../db/schema.js';
import { sendEmail } from './email.js';
import { buildMorningReport } from './reports.js';

type NotificationKind = 'night_finished' | 'needs_you' | 'budget_reached';

async function wantsEmail(db: VigilanteDb, userId: string, kind: NotificationKind): Promise<boolean> {
  const [prefs] = await db
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);
  if (!prefs) return true;
  return {
    night_finished: prefs.emailNightFinished,
    needs_you: prefs.emailNeedsYou,
    budget_reached: prefs.emailBudgetReached,
  }[kind];
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function notifyUser(
  db: VigilanteDb,
  { userId, shiftId, kind, title, body }: { userId: string; shiftId: string; kind: NotificationKind; title: string; body: string },
): Promise<void> {
  await db.insert(notifications).values({
    id: crypto.randomUUID(),
    userId,
    shiftId,
    kind,
    title,
    body,
    createdAt: new Date().toISOString(),
  });
  if (!(await wantsEmail(db, userId, kind))) return;
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user?.email) return;
  try {
    await sendEmail({
      to: user.email,
      subject: `[Vigilante] ${title}`,
      text: `${body}\n\nOpen Vigilante: ${config.appBaseUrl}/dashboard`,
      html: `<p>${escapeHtml(body)}</p><p><a href="${config.appBaseUrl}/dashboard">Open Vigilante Dashboard</a></p>`,
    });
  } catch (err) {
    // The notification in the app stands. A mail server that is down must not hold up the end of a shift.
    console.error('[Mail] Not sent:', err instanceof Error ? err.message : err);
  }
}

/** Writes the morning report of an ended shift and tells the user. A shift that has a report is left alone. */
export async function finishShiftReport(db: VigilanteDb, shiftId: string): Promise<void> {
  const [shift] = await db.select().from(nightShifts).where(eq(nightShifts.id, shiftId)).limit(1);
  if (!shift) return;
  const [written] = await db
    .select({ id: morningReports.id })
    .from(morningReports)
    .where(eq(morningReports.shiftId, shiftId))
    .limit(1);
  if (written) return;
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, shift.repositoryId)).limit(1);
  if (!repo) return;
  const tasks = await db.select().from(shiftTasks).where(eq(shiftTasks.shiftId, shiftId));
  const prs = await db.select().from(pullRequests).where(eq(pullRequests.shiftId, shiftId));

  const { summary, markdown } = buildMorningReport({
    shiftId: shift.id,
    repoFullName: repo.fullName,
    branch: repo.selectedBranch,
    isDryRun: shift.isDryRun,
    shiftStatus: shift.status,
    startedAt: shift.startedAt,
    completedAt: shift.completedAt || new Date().toISOString(),
    tasks,
    prs,
  });

  await db.insert(morningReports).values({
    id: crypto.randomUUID(),
    shiftId: shift.id,
    userId: shift.userId,
    repositoryId: repo.id,
    summaryJson: JSON.stringify(summary),
    markdownContent: markdown,
    featuredPublic: false,
    createdAt: new Date().toISOString(),
  });
  if (shift.isDryRun) return;

  const ready = `${prs.length} draft pull request${prs.length === 1 ? ' is' : 's are'} ready to review on ${repo.fullName}`;
  const needsYou = shift.status === 'needs_you';
  await notifyUser(db, {
    userId: shift.userId,
    shiftId,
    kind: needsYou ? 'needs_you' : 'night_finished',
    title: needsYou ? 'Morning review: some files need you' : `Night shift finished for ${repo.fullName}`,
    body: needsYou ? `${ready}, and ${summary.needsYouCount} file(s) need you.` : `${ready}.`,
  });
}
