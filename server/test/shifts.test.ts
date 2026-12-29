import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { DEFAULT_SAFE_SONAR_RULES, normalizeRules } from '@vigilante/shared';
import { createDatabase, type DbContext } from '../src/db/index.js';
import { config } from '../src/config.js';
import { encryptedCredentials, morningReports, nightShifts, notifications, users } from '../src/db/schema.js';
import { buildApp } from '../src/app.js';
import { encryptSecret } from '../src/security/crypto.js';
import { createUserSession } from '../src/routes/auth.js';
import type { ShiftMirror } from '../src/services/shiftMirror.js';
import { explainReason } from '../src/services/shiftTimeline.js';
import { createIsolatedDatabase } from '../../engine/test/support/isolatedDb.js';
import { decryptSecret as engineDecrypt } from '../../engine/src/shared/secretBox.js';
import { loadJobConfig } from '../../engine/src/shared/connections.js';
import { loadConfig } from '../../engine/src/shared/config.js';

const DATABASE_URL = process.env.DATABASE_URL;
const TOKENS = { github: 'test-github-token-1234', sonar: 'test-sonar-token-1234' };

function issue(key: string, rule: string, file: string, line = 1) {
  return {
    key,
    rule: `javascript:${rule}`,
    component: `me_app:${file}`,
    project: 'me_app',
    line,
    message: `Message of ${rule}.`,
    impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'LOW' }],
  };
}

describe('the rule list', () => {
  it('is the same in the app and on the server', async () => {
    const rules = JSON.parse(await readFile(new URL('../../engine/config/rules.json', import.meta.url), 'utf8'));
    expect([...DEFAULT_SAFE_SONAR_RULES]).toEqual(rules.allow);
  });

  it('brings lists of earlier versions up to date', () => {
    const oldDefault = [
      'typescript:S1128', 'typescript:S1481', 'typescript:S1854', 'typescript:S6582', 'typescript:S6557',
      'javascript:S1128', 'javascript:S1481', 'javascript:S1854', 'python:S1481', 'python:S1128',
    ];
    expect(normalizeRules(oldDefault)).toEqual([...DEFAULT_SAFE_SONAR_RULES]);
    expect(normalizeRules(['typescript:S1128', 'javascript:S1128', 's3504', 'python:S1481'])).toEqual(['S1128', 'S3504']);
  });
});

describe.skipIf(!DATABASE_URL)('shifts on the server', () => {
  let engine: { pool: Pool; url: string; drop: () => Promise<void> };
  let ctx: DbContext;
  let app: FastifyInstance;
  let mirror: ShiftMirror;
  let session: { rawToken: string; csrfToken: string };
  let issues: unknown[];
  let analyses: unknown[];
  let scansItself: boolean;
  let gitHub: Record<string, unknown>;
  const before = { ...config };

  beforeAll(async () => {
    engine = await createIsolatedDatabase(DATABASE_URL!, 'app_shifts');
  });
  afterAll(async () => {
    await engine.drop();
  });

  beforeEach(async () => {
    config.mainDatabaseUrl = engine.url;
    config.encryptionKeyIsSet = true;
    config.sonarHostUrl = 'https://sonar.test';
    issues = [issue('i1', 'S3504', 'src/a.js'), issue('i2', 'S1481', 'src/a.js', 4), issue('i3', 'S3504', 'src/b.js')];
    scansItself = false;
    gitHub = {};
    analyses = [{ key: 'a1', date: '2026-12-27T00:00:00+0000', revision: 'abc' }];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const answers: Record<string, unknown> = {
        '/api/authentication/validate': { valid: true },
        '/api/components/show': { component: { key: 'me_app', organization: 'me-org' } },
        '/api/project_analyses/search': { analyses },
        '/api/settings/values': { settings: [{ key: 'sonar.autoscan.enabled', value: String(scansItself) }] },
        '/api/issues/search': { total: issues.length, paging: { pageIndex: 1, pageSize: 500, total: issues.length }, issues },
      };
      const body = url.host === 'sonar.test' ? answers[url.pathname] : gitHub[url.pathname];
      return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
    });

    ctx = createDatabase(':memory:');
    ({ app, mirror } = await buildApp(ctx.db));
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    await ctx.db.insert(users).values({ id: userId, email: 'me@gmail.com', gmailVerifiedAt: now, displayName: 'Me', createdAt: now });
    session = await createUserSession(ctx.db, userId, false);
    for (const [kind, token] of [['github_oauth', TOKENS.github], ['sonarqube', TOKENS.sonar]]) {
      await ctx.db.insert(encryptedCredentials).values({ id: crypto.randomUUID(), userId, kind, updatedAt: now, ...encryptSecret(token) });
    }
    await engine.pool.query(`INSERT INTO workers (id, host, last_seen, tirion_ok) VALUES ('vps', 'vps', now(), true)
      ON CONFLICT (id) DO UPDATE SET last_seen = now(), tirion_ok = true`);
  });

  afterEach(async () => {
    await app.close();
    ctx.sqlite.close();
    vi.unstubAllGlobals();
    Object.assign(config, before);
    await engine.pool.query('TRUNCATE jobs, tasks, task_issues, events, workers, connections, plan_runs, report_runs CASCADE');
  });

  async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
    const res = await app.inject({
      method,
      url,
      cookies: { vigilante_sid: session.rawToken },
      headers: { 'x-csrf-token': session.csrfToken },
      ...(payload ? { payload } : {}),
    });
    return { status: res.statusCode, body: res.json() };
  }

  async function connect(name = 'app'): Promise<string> {
    const res = await call('POST', '/api/repositories', { githubOwner: 'me', githubName: name });
    expect(res.status).toBe(201);
    return res.body.repository.id;
  }

  const start = (repositoryId: string, extra: object = {}) =>
    call('POST', '/api/shifts', {
      repositoryId,
      allowedRules: [...DEFAULT_SAFE_SONAR_RULES],
      excludedFiles: ['dist/**'],
      windowMinutes: 60,
      budgetLimitUsd: 10,
      ...extra,
    });

  async function addTask(jobId: string, file: string, fields: Record<string, unknown>, rules = ['S3504']): Promise<string> {
    const names = ['job_id', 'file', ...Object.keys(fields)];
    const values = [jobId, file, ...Object.values(fields)];
    const { rows } = await engine.pool.query(
      `INSERT INTO tasks (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id::text`,
      values,
    );
    for (const [i, rule] of rules.entries()) {
      await engine.pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line) VALUES ($1, $2, $3, $4, 'n', $5, $6, $7)`,
        [rows[0].id, jobId, `${file}-${i}`, rule, `Message of ${rule}.`, file, i + 1],
      );
    }
    return rows[0].id;
  }

  const addEvent = (jobId: string, taskId: string | null, kind: string, detail: object = {}) =>
    engine.pool.query(`INSERT INTO events (job_id, task_id, worker, kind, detail) VALUES ($1, $2, 'vps', $3, $4)`, [jobId, taskId, kind, detail]);

  it("shows a shift that was started from the server's command line", async () => {
    expect((await call('GET', '/api/auth/me')).body.globalStatus).toBe('idle');
    const { rows } = await engine.pool.query(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, status)
       VALUES ('me/other', now(), now() + interval '1 hour', 2, 'running') RETURNING id::text`,
    );
    await addTask(rows[0].id, 'src/a.js', { status: 'done', pr_url: 'https://github.com/me/other/pull/1' });
    await addTask(rows[0].id, 'src/b.js', { status: 'running' });

    expect((await call('GET', '/api/auth/me')).body.globalStatus).toBe('running');
    const { body } = await call('GET', '/api/engine/status');
    expect(body.engine.activeMainJob).toMatchObject({ id: rows[0].id, tasksTotal: 2, tasksDone: 1, pullRequests: 1 });
  });

  it('hands the repository, its keys and the choices to the server', async () => {
    const repositoryId = await connect();
    const res = await start(repositoryId, { maxPullRequests: 4 });
    expect(res.status).toBe(201);
    expect(res.body.preview).toMatchObject({ analysed: true, qualifying: 3, files: 2 });

    const { rows: jobs } = await engine.pool.query('SELECT * FROM jobs');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      repo: 'me/app',
      status: 'running',
      budget_usd: '10.00',
      answers: { branch: 'main', allowedRules: [...DEFAULT_SAFE_SONAR_RULES], excludedFiles: ['dist/**'], maxOpenPrs: 4 },
    });

    // The server reads what the app wrote, with its own code
    const env = { DATABASE_URL: engine.url, WORKER_ID: 'vps', ENCRYPTION_MASTER_KEY: config.encryptionMasterKey };
    const forJob = await loadJobConfig(engine.pool, loadConfig(env, { role: 'worker' }), jobs[0]);
    expect(forJob.github).toMatchObject({ token: TOKENS.github, targetRepo: 'me/app', baseBranch: 'main', maxOpenPrs: 4 });
    expect(forJob.sonar).toMatchObject({ token: TOKENS.sonar, organization: 'me-org', targetProjectKey: 'me_app' });
    const { rows } = await engine.pool.query('SELECT * FROM connections');
    expect(JSON.stringify(rows)).not.toContain(TOKENS.github);
    expect(engineDecrypt(rows[0].sonar_token, config.encryptionMasterKey)).toBe(TOKENS.sonar);
  });

  it('runs one shift per repository, and several repositories in one night', async () => {
    const first = await connect('app');
    const second = await connect('shop');
    expect((await start(first)).status).toBe(201);
    expect((await start(second)).status).toBe(201);
    expect((await start(first)).status).toBe(409);
    const { rows } = await engine.pool.query('SELECT repo FROM jobs ORDER BY repo');
    expect(rows.map((r) => r.repo)).toEqual(['me/app', 'me/shop']);
    expect((await call('POST', '/api/repositories', { githubOwner: 'Me', githubName: 'App' })).status).toBe(409);
  });

  it('warns before a shift that would fix nothing, and starts it only when told to', async () => {
    const repositoryId = await connect();
    const none = await start(repositoryId, { allowedRules: ['S1128'] });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('confirm_start');
    expect(none.body.warnings).toEqual([
      'This shift would fix nothing. None of the 3 open issues match your rules and files. Rules with issues that are switched off: S3504 (2), S1481 (1).',
    ]);
    expect((await engine.pool.query('SELECT 1 FROM jobs')).rowCount).toBe(0);
    expect((await start(repositoryId, { allowedRules: ['S1128'], force: true })).status).toBe(201);
  });

  it('does not call an unscanned repository empty, and says when the server cannot work', async () => {
    analyses = [];
    issues = [];
    await engine.pool.query('DELETE FROM workers');
    const res = await start(await connect());
    expect(res.body.warnings).toEqual(['No worker is running on your server. The shift would wait until one is started.']);
  });

  it("warns when SonarQube's own scanning would refuse the server's", async () => {
    scansItself = true;
    const res = await start(await connect());
    expect(res.status).toBe(409);
    expect(res.body.warnings).toEqual([expect.stringContaining('Turn it off in SonarQube')]);
  });

  it('refuses rules that are never automatic and names what is missing', async () => {
    const repositoryId = await connect();
    expect((await start(repositoryId, { allowedRules: ['S3776'] })).body.error).toContain('S3776');
    config.encryptionKeyIsSet = false;
    expect((await start(repositoryId)).status).toBe(503);
    config.encryptionKeyIsSet = true;
    config.mainDatabaseUrl = '';
    expect((await start(repositoryId)).status).toBe(503);
    await ctx.db.delete(encryptedCredentials).where(eq(encryptedCredentials.kind, 'sonarqube'));
    expect((await start(repositoryId)).body.error).toBe('Connect SonarQube Cloud in Repositories first.');
    expect((await call('GET', '/api/shifts')).body.shifts).toEqual([]);
  });

  it('lists what a dry run would fix without starting anything', async () => {
    const res = await start(await connect(), { isDryRun: true });
    expect(res.status).toBe(201);
    expect((await engine.pool.query('SELECT 1 FROM jobs')).rowCount).toBe(0);
    const { shift, tasks } = (await call('GET', `/api/shifts/${res.body.shiftId}`)).body;
    expect(shift.status).toBe('completed');
    expect(tasks.map((t: { filePath: string; sonarRule: string }) => [t.filePath, t.sonarRule])).toEqual([
      ['src/a.js', 'S3504, S1481'],
      ['src/b.js', 'S3504'],
    ]);
  });

  it('follows a shift on the server to its report, also after the app was closed', async () => {
    const { shiftId } = (await start(await connect())).body;
    const jobId = (await engine.pool.query('SELECT id::text FROM jobs')).rows[0].id;
    const show = async () => (await call('GET', `/api/shifts/${shiftId}`)).body;
    const a = await addTask(jobId, 'src/a.js', { status: 'running', step: 'fixing', owner: 'vps', claims: 1, alive_until: new Date(Date.now() + 60_000) }, ['S3504', 'S1481']);
    const b = await addTask(jobId, 'src/b.js', { status: 'queued' });
    await addEvent(jobId, null, 'plan', { found: 3, safe: 3, inserted: { tasks: { inserted: 2, known: 0 } } });
    await addEvent(jobId, a, 'claim', { claims: 1 });
    await mirror.sync();

    let view = await show();
    expect(view.tasks.map((t: { filePath: string; status: string; attemptCount: number }) => [t.filePath, t.status, t.attemptCount])).toEqual([
      ['src/a.js', 'fixing', 1],
      ['src/b.js', 'queued', 0],
    ]);
    expect(view.workers).toMatchObject([{ id: 'vps', status: 'busy', currentTaskId: view.tasks[0].id }]);
    expect(view.events.map((e: { title: string }) => e.title).sort()).toEqual(['Planned fixes in 2 files', 'Started on src/a.js']);

    // The checks run one after the other, and the app knows which one a file is in
    const stage = async () => (await mirror.sync(), (await show()).tasks[0].stage);
    expect(view.tasks[0].stage).toBe('fixing');
    await engine.pool.query(`UPDATE tasks SET step = 'verifying', updated_at = now() WHERE id = $1`, [a]);
    expect(await stage()).toBe('testing');
    await addEvent(jobId, a, 'verify_step', { step: 'gate' });
    expect(await stage()).toBe('checking');

    // The rest of the night happens while nobody looks
    await addEvent(jobId, a, 'tirion_run', { model: 'main:model-x', kind: 'ok' });
    await addEvent(jobId, a, 'pr', { url: 'https://github.com/me/app/pull/7', number: 7 });
    await engine.pool.query(
      `UPDATE tasks SET status = 'done', step = 'pr_open', pr_url = 'https://github.com/me/app/pull/7', branch = 'fix/task-1-t1', tested = false, tokens = 900, cost_usd = 0.25, updated_at = now() + interval '1 second' WHERE id = $1`,
      [a],
    );
    await addEvent(jobId, b, 'attempt_failed', { reason: 'tests_failed', error: '1 failing' });
    await addEvent(jobId, b, 'needs_human', { reason: 'tests_failed', error: '1 failing' });
    await engine.pool.query(
      `UPDATE tasks SET status = 'needs_human', attempts = 2, claims = 1, reason = 'tests_failed', error = '1 failing', updated_at = now() + interval '1 second' WHERE id = $1`,
      [b],
    );
    await engine.pool.query(`UPDATE jobs SET status = 'stopped', stop_reason = 'window_end'`);
    await addEvent(jobId, null, 'job_stopped', { reason: 'window_end' });
    await mirror.sync();
    await mirror.sync();

    view = await show();
    expect(view.shift).toMatchObject({ status: 'needs_you', budgetSpentUsd: 0.25, tokensUsed: 900 });
    expect(view.tasks[0]).toMatchObject({ status: 'done', modelUsed: 'main:model-x', issueGone: true, attemptCount: 1 });
    expect(view.tasks[1]).toMatchObject({ status: 'needs_you', attemptCount: 2, failureReason: explainReason('tests_failed', '1 failing').why });
    expect(view.events).toHaveLength(6);

    const { pullRequests } = (await call('GET', '/api/pull-requests')).body;
    expect(pullRequests).toHaveLength(1);
    expect(pullRequests[0]).toMatchObject({ githubPrNumber: 7, title: 'fix(S3504, S1481): src/a.js', evidence: { untested: true, testsPassed: false } });

    const { reports } = (await call('GET', '/api/reports')).body;
    expect(reports).toHaveLength(1);
    expect(reports[0].summary).toMatchObject({ beforeIssueCount: 3, verifiedFixedOnBranchCount: 2, needsYouCount: 1, totalCostUsd: 0.25 });
    expect(reports[0].summary.successes[0].prUrl).toBe('https://github.com/me/app/pull/7');
    const sent = await ctx.db.select().from(notifications);
    expect(sent.map((n) => [n.kind, n.body])).toEqual([
      ['needs_you', '1 draft pull request is ready to review on me/app, and 1 file(s) need you.'],
    ]);
  });

  it('stops safely: the server finishes its step before the shift ends', async () => {
    const { shiftId } = (await start(await connect())).body;
    const jobId = (await engine.pool.query('SELECT id::text FROM jobs')).rows[0].id;
    await addTask(jobId, 'src/a.js', { status: 'running', step: 'verifying', owner: 'vps', claims: 1, alive_until: new Date(Date.now() + 60_000) });
    expect((await call('POST', `/api/shifts/${shiftId}/stop-safely`, {})).status).toBe(200);
    await mirror.sync();
    const status = async () => (await call('GET', `/api/shifts/${shiftId}`)).body.shift.status;
    expect(await status()).toBe('pausing');
    expect((await engine.pool.query('SELECT status, stop_reason FROM jobs')).rows).toEqual([{ status: 'stopped', stop_reason: 'user_safe_stop' }]);
    await engine.pool.query('UPDATE tasks SET alive_until = NULL');
    await mirror.sync();
    expect(await status()).toBe('paused');
  });

  it('shows a restarted worker once, with its newest fix, while the lease from before the crash runs out', async () => {
    const { shiftId } = (await start(await connect())).body;
    const jobId = (await engine.pool.query('SELECT id::text FROM jobs')).rows[0].id;
    const lease = (seconds: number) => ({ status: 'running', step: 'fixing', owner: 'vps', claims: 1, alive_until: new Date(Date.now() + seconds * 1000) });
    await addTask(jobId, 'src/a.js', lease(20));
    const b = await addTask(jobId, 'src/b.js', lease(45));
    await mirror.sync();
    const { workers } = (await call('GET', `/api/shifts/${shiftId}`)).body;
    expect(workers).toMatchObject([{ id: 'vps', status: 'busy', currentTaskId: `${shiftId}-t${b}` }]);
  });

  it('ends a shift at its budget and says so once, also when the mail server is down', async () => {
    Object.assign(config, { smtpHost: '127.0.0.1', smtpPort: 1, smtpUser: 'me' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { shiftId } = (await start(await connect())).body;
    await engine.pool.query(`UPDATE jobs SET status = 'stopped', stop_reason = 'budget'`);
    await mirror.sync();
    await mirror.sync();
    expect((await call('GET', `/api/shifts/${shiftId}`)).body.shift.status).toBe('paused');
    expect((await ctx.db.select().from(notifications)).map((n) => n.kind).sort()).toEqual(['budget_reached', 'night_finished']);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('writes the report after all when the app was closed at that very moment', async () => {
    const { shiftId } = (await start(await connect())).body;
    await engine.pool.query(`UPDATE jobs SET status = 'stopped', stop_reason = 'window_end'`);
    await ctx.db.update(nightShifts).set({ status: 'completed', completedAt: new Date().toISOString() });
    await mirror.sync();
    await mirror.sync();
    expect(await ctx.db.select().from(morningReports)).toMatchObject([{ shiftId }]);
  });

  it('copies the other shifts when one cannot be copied', async () => {
    const first = (await start(await connect('app'))).body.shiftId;
    const second = (await start(await connect('shop'))).body.shiftId;
    await ctx.db.update(nightShifts).set({ mainJobId: 'broken' }).where(eq(nightShifts.id, first));
    await engine.pool.query(`UPDATE jobs SET status = 'stopped', stop_reason = 'window_end'`);
    await expect(mirror.sync()).rejects.toThrow('broken');
    expect((await call('GET', `/api/shifts/${second}`)).body.shift.status).toBe('completed');
  });

  it('takes the keys off the server when a key or the account is removed, but not under a running shift', async () => {
    const { shiftId } = (await start(await connect())).body;
    const saved = async () => (await engine.pool.query('SELECT repo FROM connections')).rowCount;
    for (const url of ['/api/integrations/sonarqube', '/api/auth/account']) {
      const res = await call('DELETE', url);
      expect(res.status).toBe(409);
      expect(res.body.error).toContain('A shift is still running on me/app');
    }
    expect(await saved()).toBe(1);
    await call('POST', `/api/shifts/${shiftId}/stop-safely`, {});

    config.mainDatabaseUrl = 'postgres://nobody@127.0.0.1:1/none';
    expect((await call('DELETE', '/api/auth/account')).status).toBe(503);
    config.mainDatabaseUrl = engine.url;
    expect((await call('DELETE', '/api/auth/account')).status).toBe(200);
    expect(await saved()).toBe(0);
    expect(await ctx.db.select().from(users)).toEqual([]);
  });

  describe('the pre-scan', () => {
    const scan = async (repositoryId: string) => (await call('POST', `/api/repositories/${repositoryId}/prescan`, {})).body.prescan;
    const failing = (prescan: { checks: Array<{ key: string; status: string }> }, status: string) =>
      prescan.checks.filter((check) => check.status === status).map((check) => check.key);

    it('passes when everything a shift needs is there, and lists what it would fix', async () => {
      gitHub = {
        '/repos/me/app': { default_branch: 'main' },
        '/repos/me/app/branches/main': { protected: true },
        '/repos/me/app/actions/workflows': { total_count: 1 },
        '/repos/me/app/commits/main/check-runs': { check_runs: [{ status: 'completed', conclusion: 'success' }] },
      };
      const repositoryId = await connect();
      expect((await call('GET', '/api/prescans/latest')).body).toEqual({ prescan: null });
      const prescan = await scan(repositoryId);
      expect(prescan).toMatchObject({ status: 'passed', clarifications: [] });
      expect(prescan.issuesSummary).toMatchObject({
        totalIssues: 3,
        buckets: [
          { rule: 'S3504', count: 2, files: ['src/a.js', 'src/b.js'] },
          { rule: 'S1481', count: 1, files: ['src/a.js'] },
        ],
      });
      expect((await call('GET', `/api/prescans/latest?repositoryId=${repositoryId}`)).body.prescan).toMatchObject({ id: prescan.id, checks: prescan.checks });
      expect((await engine.pool.query('SELECT 1 FROM jobs')).rowCount).toBe(0);
    });

    it('names each thing that would stop a shift', async () => {
      gitHub = {
        '/repos/me/app': { default_branch: 'main' },
        '/repos/me/app/commits/main/check-runs': { check_runs: [{ status: 'completed', conclusion: 'failure' }] },
      };
      scansItself = true;
      await engine.pool.query('UPDATE workers SET tirion_ok = false');
      const repositoryId = await connect();
      const broken = await scan(repositoryId);
      expect(broken.status).toBe('failed');
      expect(failing(broken, 'fail')).toEqual(['model_key_quota', 'main_tests_pass']);
      expect(broken.clarifications).toEqual([expect.stringContaining('Turn it off in SonarQube')]);

      gitHub = {};
      await ctx.db.delete(encryptedCredentials).where(eq(encryptedCredentials.kind, 'sonarqube'));
      await engine.pool.query('DELETE FROM workers');
      expect(failing(await scan(repositoryId), 'fail')).toEqual(['repository_access', 'sonarqube_token', 'workers_online']);
    });
  });
});
