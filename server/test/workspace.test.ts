import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { config } from '../src/config.js';
import { encryptedCredentials, morningReports, nightShifts, notifications, pullRequests, repositories, shiftTasks, users } from '../src/db/schema.js';
import { decryptSecret, encryptSecret } from '../src/security/crypto.js';
import { fakeFetch, startTestApp, type FakeCall, type FakeWeb, type Person, type TestApp } from './support/testApp.js';

const NOW = '2026-12-28T00:00:00.000Z';

describe('the pages of one person', () => {
  let t: TestApp;
  let me: Person;
  let web: FakeWeb;
  let calls: FakeCall[];
  const before = { ...config };

  beforeEach(async () => {
    config.mainDatabaseUrl = '';
    config.sonarHostUrl = 'https://sonar.test';
    web = {};
    const fake = fakeFetch(web);
    calls = fake.calls;
    vi.stubGlobal('fetch', fake.fetch);
    t = await startTestApp();
    me = await t.person({ email: 'me@gmail.com', githubUsername: 'me', defaultGithubOwner: 'me' });
  });
  afterEach(async () => {
    await t.close();
    vi.unstubAllGlobals();
    Object.assign(config, before);
  });

  const saveKey = (kind: string, token: string, as = me) =>
    t.ctx.db.insert(encryptedCredentials).values({ id: crypto.randomUUID(), userId: as.id, kind, updatedAt: NOW, ...encryptSecret(token) });

  async function connect(payload: object = {}, as = me): Promise<string> {
    const res = await t.call('POST', '/api/repositories', { githubOwner: 'me', githubName: 'app', ...payload }, as);
    expect(res.status).toBe(201);
    return res.body.repository.id;
  }

  /** A finished shift with one pull request and its report. */
  async function finishedShift(repositoryId: string, as = me) {
    const [shiftId, taskId, prId, reportId] = Array.from({ length: 4 }, () => crypto.randomUUID());
    const shared = { userId: as.id, repositoryId };
    await t.ctx.db.insert(nightShifts).values({ id: shiftId, ...shared, status: 'completed', isDryRun: false, configJson: '{}', startedAt: NOW, endsAt: NOW, completedAt: NOW, createdAt: NOW });
    await t.ctx.db.insert(pullRequests).values({ id: prId, ...shared, shiftId, taskId, githubPrNumber: 7, githubUrl: 'https://github.com/me/app/pull/7', branchName: 'fix/1', title: 'fix(S3504, S1481): src/a.js', status: 'ready', evidenceJson: '{"testsPassed":true}', createdAt: NOW, updatedAt: NOW });
    await t.ctx.db.insert(morningReports).values({ id: reportId, ...shared, shiftId, summaryJson: '{"doneCount":1}', markdownContent: '# Night', featuredPublic: false, createdAt: NOW });
    return { shiftId, taskId, prId, reportId };
  }

  describe('repositories and keys', () => {
    it('connects a repository with safe settings, and refuses incomplete ones', async () => {
      const id = await connect();
      const { repositories: list } = (await t.call('GET', '/api/repositories', undefined, me)).body;
      expect(list).toMatchObject([{ id, fullName: 'me/app', selectedBranch: 'main', allowedRules: [...DEFAULT_SAFE_SONAR_RULES], excludedPaths: ['dist/**', 'node_modules/**', '**/*.test.*'] }]);
      expect((await t.call('POST', '/api/repositories', { githubOwner: 'me' }, me)).status).toBe(400);
      expect((await t.call('POST', '/api/repositories', { githubOwner: 'ME', githubName: 'App' }, me)).status).toBe(409);
    });

    it('drops the SonarQube project when a connection is pointed at another repository', async () => {
      const id = await connect({ sonarProjectKey: 'me_app', sonarOrg: 'me-org' });
      const change = async (payload: object) => (await t.call('PATCH', `/api/repositories/${id}`, payload, me)).body.repository;
      expect(await change({ selectedBranch: 'dev' })).toMatchObject({ selectedBranch: 'dev', sonarProjectKey: 'me_app', sonarOrg: 'me-org' });
      expect(await change({ githubName: 'shop' })).toMatchObject({ fullName: 'me/shop', sonarProjectKey: null, sonarOrg: null });
    });

    it('keeps one person out of another one\'s data', async () => {
      const other = await t.person();
      const id = await connect({}, other);
      const { prId, reportId } = await finishedShift(id, other);
      expect((await t.call('PATCH', `/api/repositories/${id}`, { selectedBranch: 'x' }, me)).status).toBe(404);
      expect((await t.call('POST', `/api/repositories/${id}/prescan`, {}, me)).status).toBe(404);
      expect((await t.call('POST', `/api/pull-requests/${prId}/sync`, {}, me)).status).toBe(404);
      expect((await t.call('POST', `/api/pull-requests/${prId}/reject`, { reason: 'no' }, me)).status).toBe(404);
      expect((await t.call('GET', `/api/reports/${reportId}`, undefined, me)).status).toBe(404);
      expect((await t.call('GET', `/api/reports/${reportId}/markdown`, undefined, me)).status).toBe(404);
      expect((await t.call('GET', '/api/repositories', undefined, me)).body.repositories).toEqual([]);
    });

    it('checks keys before it saves them, encrypted, and shows only their last four characters', async () => {
      const save = (path: string, payload: object) => t.call('POST', `/api/integrations/${path}`, payload, me);
      expect((await save('github-token', { token: 'ghp_wrong' })).status).toBe(400);
      web['GET api.github.com/user'] = { id: 7, login: 'me', avatar_url: 'a' };
      expect((await save('github-token', { token: 'ghp_secret_1234' })).body).toEqual({ connected: true, username: 'me', last4: '1234' });

      web['GET sonar.test/api/authentication/validate'] = { valid: false };
      expect((await save('sonarqube', { token: 'sq_secret_5678' })).status).toBe(400);
      web['GET sonar.test/api/authentication/validate'] = { valid: true };
      expect((await save('sonarqube', { token: 'sq_secret_5678', projectKey: 'gone' })).body).toEqual({ connected: true, projectAccessible: false, last4: '5678' });

      const shown = await t.call('GET', '/api/integrations', undefined, me);
      expect(shown.body).toMatchObject({ github: { connected: true, last4: '1234' }, sonarqube: { connected: true, last4: '5678' }, llmDefault: { connected: false } });
      expect(shown.text).not.toContain('secret');
      const saved = await t.ctx.db.select().from(encryptedCredentials);
      expect(JSON.stringify(saved)).not.toContain('secret');
      expect(saved.map((key) => decryptSecret(key)).sort()).toEqual(['ghp_secret_1234', 'sq_secret_5678']);
    });

    it('removes only the key it was asked to remove', async () => {
      await saveKey('github_oauth', 'gh-1234');
      await saveKey('llm_default', 'model-1234');
      expect((await t.call('DELETE', '/api/integrations/something', undefined, me)).status).toBe(404);
      expect((await t.call('DELETE', '/api/integrations/github', undefined, me)).status).toBe(200);
      expect((await t.ctx.db.select().from(encryptedCredentials)).map((c) => c.kind)).toEqual(['llm_default']);
    });

    it('lists the repositories of GitHub, own ones first', async () => {
      const list = () => t.call('GET', '/api/github/repos', undefined, me);
      expect((await list()).body).toEqual({ connected: false, defaultGithubOwner: 'me', repos: [] });
      await saveKey('github_oauth', 'gh-1234');
      expect((await list()).status).toBe(502);
      const repo = (id: number, owner: string, name: string) => ({ id, name, full_name: `${owner}/${name}`, owner: { login: owner }, default_branch: 'main', private: false });
      web['GET api.github.com/user/repos'] = [repo(1, 'team', 'api'), repo(2, 'Me', 'app')];
      const { body } = await list();
      expect(body.repos.map((r: { fullName: string }) => r.fullName)).toEqual(['Me/app', 'team/api']);
      expect(body.suggestedDefaultRepo).toBe('Me/app');
      expect(calls.at(-1)?.headers.get('authorization')).toBe('Bearer gh-1234');
    });
  });

  describe('pull requests', () => {
    const PR = 'api.github.com/repos/me/app/pulls/7';

    it('takes over what happened on GitHub, and keeps what it knew when GitHub does not answer', async () => {
      const { prId } = await finishedShift(await connect());
      const sync = () => t.call('POST', `/api/pull-requests/${prId}/sync`, {}, me);
      const shown = async () => (await t.call('GET', '/api/pull-requests', undefined, me)).body.pullRequests[0].status;
      expect((await sync()).status).toBe(400);
      await saveKey('github_oauth', 'gh-1234');
      web[`GET ${PR}`] = { state: 'closed', merged: true };
      expect((await sync()).body).toEqual({ status: 'merged' });
      web[`GET ${PR}`] = new Response('', { status: 503 });
      expect((await sync()).status).toBe(502);
      expect(await shown()).toBe('merged');
      web[`GET ${PR}`] = { state: 'closed', merged: false };
      await sync();
      expect(await shown()).toBe('closed');
      expect((await t.call('GET', '/api/pull-requests?status=ready', undefined, me)).body.pullRequests).toEqual([]);
    });

    it('closes a rejected one on GitHub first, then switches its rules off for that repository', async () => {
      const repositoryId = await connect();
      const { prId } = await finishedShift(repositoryId);
      await saveKey('github_oauth', 'gh-1234');
      const reject = (payload: object) => t.call('POST', `/api/pull-requests/${prId}/reject`, payload, me);
      const rules = async () => (await t.call('GET', '/api/repositories', undefined, me)).body.repositories[0].allowedRules;
      expect((await reject({ reason: ' ' })).status).toBe(400);
      expect((await reject({ reason: 'Not wanted' })).status).toBe(502);
      expect(await rules()).toContain('S3504');

      web[`PATCH ${PR}`] = { state: 'closed' };
      expect((await reject({ reason: 'Not wanted' })).status).toBe(200);
      expect(JSON.parse(calls.at(-1)!.body)).toEqual({ state: 'closed' });
      expect(await rules()).toEqual(DEFAULT_SAFE_SONAR_RULES.filter((rule) => rule !== 'S3504' && rule !== 'S1481'));
      const [repo] = await t.ctx.db.select().from(repositories).where(eq(repositories.id, repositoryId));
      expect(JSON.parse(repo.rejectedPatternsJson)).toEqual(['S3504, S1481: Not wanted']);

      // Closed on GitHub by the rejection, so a later look must not turn it into "closed"
      web[`GET ${PR}`] = { state: 'closed', merged: false };
      expect((await t.call('POST', `/api/pull-requests/${prId}/sync`, {}, me)).body).toEqual({ status: 'rejected' });
    });
  });

  it('shows the change of a pull request, and asks GitHub for it only once', async () => {
    const repositoryId = await connect();
    const { prId, taskId, shiftId } = await finishedShift(repositoryId);
    await t.ctx.db.insert(shiftTasks).values({ id: taskId, shiftId, userId: me.id, repositoryId, sonarIssueKey: 'k', sonarRule: 'S1481', sonarMessage: 'm', filePath: 'src/a.js', status: 'done', createdAt: NOW, updatedAt: NOW });
    const changes = (as = me) => t.call('GET', `/api/pull-requests/${prId}/changes`, undefined, as);
    expect((await changes()).body).toEqual({ diff: null });

    await saveKey('github_oauth', 'gh-1234');
    expect((await changes()).status).toBe(502);
    web['GET api.github.com/repos/me/app/pulls/7/files'] = [{ filename: 'b.js', patch: 'other' }, { filename: 'src/a.js', patch: '@@ -1 +1 @@\n-a\n+b' }];
    expect((await changes()).body).toEqual({ diff: '@@ -1 +1 @@\n-a\n+b' });
    const asked = calls.length;
    expect((await changes()).body).toEqual({ diff: '@@ -1 +1 @@\n-a\n+b' });
    expect(calls).toHaveLength(asked);
    expect((await changes(await t.person())).status).toBe(404);
  });

  it('shows reports and lets them be downloaded', async () => {
    const { shiftId, reportId } = await finishedShift(await connect());
    expect((await t.call('GET', '/api/reports', undefined, me)).body.reports).toMatchObject([{ id: reportId, summary: { doneCount: 1 } }]);
    expect((await t.call('GET', `/api/reports/${reportId}`, undefined, me)).body.report.summary).toEqual({ doneCount: 1 });
    const file = await t.app.inject({ method: 'GET', url: `/api/reports/${reportId}/markdown`, cookies: me.cookies });
    expect(file.body).toBe('# Night');
    expect(file.headers['content-disposition']).toBe(`attachment; filename="vigilante-morning-report-${shiftId.slice(0, 8)}.md"`);

    // The landing page shows nothing of it until it is featured
    expect((await t.call('GET', '/api/public/featured-example')).body).toEqual({ example: null });
    await t.ctx.db.update(morningReports).set({ featuredPublic: true });
    expect((await t.call('GET', '/api/public/featured-example')).body.example.pullRequest.title).toBe('fix(S3504, S1481): src/a.js');
  });

  describe('settings', () => {
    it('saves notification choices and the profile, and refuses values of the wrong kind', async () => {
      const save = (payload: object) => t.call('PUT', '/api/settings/preferences', payload, me);
      expect((await t.call('GET', '/api/settings/preferences', undefined, me)).body.preferences).toMatchObject({ emailNightFinished: true, emailNeedsYou: true, emailBudgetReached: true });
      expect((await save({ emailNightFinished: 'yes' })).status).toBe(400);
      expect((await save({ emailNightFinished: false, displayName: ' Night Owl ', defaultGithubOwner: '' })).body.preferences).toMatchObject({ emailNightFinished: false, emailNeedsYou: true });
      expect((await save({ emailNeedsYou: false })).body.preferences).toMatchObject({ emailNightFinished: false, emailNeedsYou: false });
      expect((await t.call('GET', '/api/auth/me', undefined, me)).body.user).toMatchObject({ displayName: 'Night Owl', defaultGithubOwner: 'me' });
    });

    it('marks notifications as read, only one\'s own', async () => {
      const other = await t.person();
      const add = (id: string, userId: string) => t.ctx.db.insert(notifications).values({ id, userId, kind: 'needs_you', title: id, body: '', createdAt: NOW });
      await add('a', me.id);
      await add('b', me.id);
      await add('c', other.id);
      const unread = async (as: Person) => (await t.call('GET', '/api/notifications', undefined, as)).body.unreadCount;
      await t.call('POST', '/api/notifications/c/read', {}, me);
      await t.call('POST', '/api/notifications/a/read', {}, me);
      expect([await unread(me), await unread(other)]).toEqual([1, 1]);
      await t.call('POST', '/api/notifications/read-all', {}, me);
      expect([await unread(me), await unread(other)]).toEqual([0, 1]);
    });

    it('remembers the guided tour and finds help', async () => {
      const seen = async () => (await t.call('GET', '/api/auth/me', undefined, me)).body.user.tourCompleted;
      await t.call('POST', '/api/settings/tour-complete', {}, me);
      expect(await seen()).toBe(true);
      await t.call('POST', '/api/settings/tour-reset', {}, me);
      expect(await seen()).toBe(false);
      const ids = async (q: string) => (await t.call('GET', `/api/help/search?q=${q}`)).body.articles.map((a: { id: string }) => a.id);
      expect(await ids('crash')).toEqual(['stop-safely']);
      expect((await ids('')).length).toBeGreaterThan(3);
    });
  });

  describe('developer mode', () => {
    const slot = { slot: 'llm_tirion_1', provider: 'custom', modelName: 'model-x', customEndpoint: 'https://models.test/v1' };
    const MODEL = 'POST models.test/v1/chat/completions';
    const answer = { choices: [{ message: { tool_calls: [{ function: { name: 'verify_connection' } }] } }], usage: { total_tokens: 10 } };

    it('stays closed until the person confirms who they are, and can be switched off', async () => {
      const paths = [['GET', 'config'], ['GET', 'metrics'], ['PUT', 'config'], ['POST', 'test-connection'], ['POST', 'reset'], ['DELETE', 'keys/llm_tirion_1']] as const;
      for (const [method, path] of paths) {
        expect([path, (await t.call(method, `/api/developer-mode/${path}`, method === 'GET' ? undefined : {}, me)).status]).toEqual([path, 403]);
      }
      const unlock = (payload: object) => t.call('POST', '/api/developer-mode/unlock', payload, me);
      expect((await unlock({ githubUsernameConfirm: 'someone' })).status).toBe(401);
      expect((await unlock({ githubUsernameConfirm: 'ME' })).body).toEqual({ developerModeEnabled: true });
      expect((await unlock({ enable: false })).body).toEqual({ developerModeEnabled: false });
    });

    it('saves a model only after it called a tool, and never shows its key', async () => {
      await t.ctx.db.update(users).set({ developerModeEnabled: true });
      const save = (payload: object) => t.call('PUT', '/api/developer-mode/config', payload, me);
      expect((await save({ ...slot, slot: 'github_oauth', apiKey: 'k' })).status).toBe(400);
      expect((await save(slot)).status).toBe(400);
      web[MODEL] = { choices: [{ message: { content: 'ready' } }] };
      expect((await save({ ...slot, apiKey: 'key-secret-1234' })).status).toBe(400);
      expect(await t.ctx.db.select().from(encryptedCredentials)).toEqual([]);

      web[MODEL] = answer;
      expect((await save({ ...slot, apiKey: 'key-secret-1234' })).body).toMatchObject({ saved: true, last4: '1234' });
      // Without a new key the saved one is kept
      expect((await save({ ...slot, modelName: 'model-y' })).body).toMatchObject({ saved: true, last4: '1234' });
      const shown = await t.call('GET', '/api/developer-mode/config', undefined, me);
      expect(shown.body.slots.llm_tirion_1).toMatchObject({ modelName: 'model-y', hasKey: true, last4: '1234' });
      expect(shown.text).not.toContain('secret');

      expect((await t.call('DELETE', '/api/developer-mode/keys/llm_tirion_1', undefined, me)).status).toBe(200);
      expect(await t.ctx.db.select().from(encryptedCredentials)).toEqual([]);
    });

    it('never sends another saved key to a model address', async () => {
      await t.ctx.db.update(users).set({ developerModeEnabled: true });
      await saveKey('github_oauth', 'gh-secret-1234');
      web[MODEL] = answer;
      expect((await t.call('POST', '/api/developer-mode/test-connection', { ...slot, slot: 'github_oauth' }, me)).status).toBe(400);
      expect(calls).toEqual([]);
      expect((await t.call('POST', '/api/developer-mode/test-connection', { ...slot, apiKey: 'k' }, me)).body.ok).toBe(true);
    });

    it('counts cost per model and success per rule', async () => {
      await t.ctx.db.update(users).set({ developerModeEnabled: true });
      const repositoryId = await connect();
      const { shiftId } = await finishedShift(repositoryId);
      const task = (id: string, status: string, sonarRule: string, costUsd: number) =>
        t.ctx.db.insert(shiftTasks).values({ id, shiftId, userId: me.id, repositoryId, filePath: `${id}.js`, sonarIssueKey: id, sonarRule, sonarMessage: '', status, modelUsed: 'model-x', tokensUsed: 100, costUsd, traceJson: '[]', createdAt: NOW, updatedAt: NOW });
      await task('a', 'done', 'S3504, S1481', 0.25);
      await task('b', 'needs_you', 'S3504', 0.05);
      const { body } = await t.call('GET', '/api/developer-mode/metrics', undefined, me);
      expect(body.models).toEqual([{ model: 'model-x', tokens: 200, costUsd: 0.3, tasks: 2 }]);
      expect(body.rules).toEqual([
        { rule: 'S3504', total: 2, passed: 1, passRate: 50 },
        { rule: 'S1481', total: 1, passed: 1, passRate: 100 },
      ]);
    });
  });
});
