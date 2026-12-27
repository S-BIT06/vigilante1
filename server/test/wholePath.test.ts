import crypto from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DbContext } from '../src/db/index.js';
import { config } from '../src/config.js';
import { encryptedCredentials, users } from '../src/db/schema.js';
import { buildApp } from '../src/app.js';
import { encryptSecret } from '../src/security/crypto.js';
import { createUserSession } from '../src/routes/auth.js';
import type { ShiftMirror } from '../src/services/shiftMirror.js';
import { createIsolatedDatabase } from '../../engine/test/support/isolatedDb.js';
import { createFakeSonarServer, listen } from '../../engine/test/support/fakeSonarServer.js';
import {
  createFakeWorld,
  FAKE_PROJECT_KEY,
  FAKE_REPO,
  FAKE_TOKENS,
  removeFakeWorldRows,
  workerEnv,
} from '../../engine/test/support/fakeWorld.js';

/**
 * The whole path a user takes: connect a repository in the app, start a shift, and find draft pull
 * requests and a report. The server's two real processes do the work, with real git, PostgreSQL and
 * rule checks. Only GitHub, SonarQube and the model are stand-ins.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const engineFile = (file: string) => fileURLToPath(new URL(`../../engine/${file}`, import.meta.url));

describe.skipIf(!DATABASE_URL)('from connecting a repository to its pull requests', () => {
  let engine: Awaited<ReturnType<typeof createIsolatedDatabase>>;
  let dir: string;
  let sonar: Server;
  let ctx: DbContext;
  let app: FastifyInstance;
  let mirror: ShiftMirror;
  const children: ChildProcess[] = [];
  const before = { ...config };
  let output = '';

  beforeAll(async () => {
    engine = await createIsolatedDatabase(DATABASE_URL!, 'whole_path');
    dir = await mkdtemp(path.join(tmpdir(), 'whole-path-'));
  });

  afterAll(async () => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    await app?.close();
    ctx?.sqlite.close();
    Object.assign(config, before);
    await new Promise((resolve) => (sonar ? sonar.close(resolve) : resolve(null)));
    await engine.drop();
    await rm(dir, { recursive: true, force: true });
  });

  function startProcess(script: string, env: Record<string, string>): Promise<number | null> {
    const child = spawn(process.execPath, [engineFile(script)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk));
    return new Promise((resolve) => child.once('exit', resolve));
  }

  it('fixes two files of a repository that was just connected', async () => {
    const world = await createFakeWorld({ pool: engine.pool, dir, taskCount: 2, planned: false });
    await removeFakeWorldRows(engine.pool, world); // the app writes the connection and the job here
    sonar = createFakeSonarServer({
      originDir: world.originDir,
      firstNight: true,
      issues: world.files.map((file: string, i: number) => ({
        key: `main-${i}`,
        rule: 'javascript:S3504',
        component: `${FAKE_PROJECT_KEY}:${file}`,
        project: FAKE_PROJECT_KEY,
        line: 1,
        message: 'Unexpected var, use let or const instead.',
        impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'LOW' }],
      })),
    });
    const sonarPort = await listen(sonar);
    const { JOB_ID: _job, ...env } = workerEnv(world, 'vps', { sonarPort, base: { ...process.env, DATABASE_URL: engine.url } });
    Object.assign(config, {
      mainDatabaseUrl: engine.url,
      sonarHostUrl: env.SONAR_HOST_URL,
      encryptionMasterKey: env.ENCRYPTION_MASTER_KEY,
      encryptionKeyIsSet: true,
    });

    const control = startProcess('src/control/scheduler.js', {
      ...env,
      WORKER_ID: 'control',
      OMEGA_HARNESS_DIR: path.join(dir, 'omega-control'),
      RUNS_DIR: path.join(dir, 'runs'),
    });
    const workers = startProcess('src/worker/supervisor.js', env);

    ctx = createDatabase(':memory:');
    ({ app, mirror } = await buildApp(ctx.db));
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    await ctx.db.insert(users).values({ id: userId, email: 'me@gmail.com', gmailVerifiedAt: now, displayName: 'Me', createdAt: now });
    for (const [kind, token] of [['github_oauth', FAKE_TOKENS.github], ['sonarqube', FAKE_TOKENS.sonar]]) {
      await ctx.db.insert(encryptedCredentials).values({ id: crypto.randomUUID(), userId, kind, updatedAt: now, ...encryptSecret(token) });
    }
    const session = await createUserSession(ctx.db, userId, false);
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await app.inject({
        method,
        url,
        cookies: { vigilante_sid: session.rawToken },
        headers: { 'x-csrf-token': session.csrfToken },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return res.json();
    };
    const waitUntil = async (what: string, isDone: () => Promise<boolean>) => {
      const deadline = Date.now() + 45_000;
      while (!(await isDone())) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}\n${output.slice(-6000)}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };

    const [githubOwner, githubName] = FAKE_REPO.split('/');
    const { repository } = await call('POST', '/api/repositories', { githubOwner, githubName, sonarProjectKey: FAKE_PROJECT_KEY });
    await waitUntil('the worker to be online', async () => (await call('GET', '/api/engine/status')).engine.workers.some((w: { tirionOk: boolean }) => w.tirionOk));
    const { shiftId, preview } = await call('POST', '/api/shifts', { repositoryId: repository.id, allowedRules: repository.allowedRules });
    expect(preview.analysed).toBe(false);

    const show = () => call('GET', `/api/shifts/${shiftId}`);
    await waitUntil('two finished fixes', async () => {
      await mirror.sync();
      const { tasks } = await show();
      return tasks.length === 2 && tasks.every((t: { status: string }) => t.status === 'done');
    });
    await call('POST', `/api/shifts/${shiftId}/stop-safely`, {});
    await waitUntil('the end of the shift', async () => {
      await mirror.sync();
      return (await show()).shift.status === 'paused';
    });

    const { pullRequests } = await call('GET', '/api/pull-requests');
    expect(pullRequests.map((pr: { title: string }) => pr.title).sort()).toEqual(['fix(S3504): lib/f1.js', 'fix(S3504): lib/f2.js']);
    for (const pr of pullRequests) {
      expect(pr.evidence).toMatchObject({ testsPassed: true, untested: false });
      const changed = execFileSync('git', ['--git-dir', world.originDir, 'diff', '--name-only', `main...${pr.branchName}`], { encoding: 'utf8' });
      expect(changed.trim()).toBe(pr.title.split(': ')[1]);
    }
    const { events } = await show();
    const titles = events.map((e: { title: string }) => e.title);
    expect(titles).toEqual(expect.arrayContaining(['Scanned the repository', 'Planned fixes in 2 files', 'Draft pull request ready for lib/f1.js', 'The shift is ending']));
    const { reports } = await call('GET', '/api/reports');
    expect(reports[0].summary).toMatchObject({ beforeIssueCount: 2, verifiedFixedOnBranchCount: 2, needsYouCount: 0 });

    for (const child of children) child.kill('SIGTERM');
    expect(await Promise.all([control, workers])).toEqual([0, 0]);
    for (const secret of Object.values(FAKE_TOKENS)) expect(output).not.toContain(secret);
  }, 90_000);
});
