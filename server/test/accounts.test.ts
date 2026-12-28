import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { config } from '../src/config.js';
import { authTokens, encryptedCredentials, repositories, sessions, users } from '../src/db/schema.js';
import { decryptSecret, encryptSecret } from '../src/security/crypto.js';
import { hashPassword } from '../src/security/password.js';
import { devEmailOutbox } from '../src/services/email.js';
import { fakeFetch, startTestApp, type FakeCall, type FakeWeb, type TestApp } from './support/testApp.js';

const OLD = 'Obsidian#Owl!Night92';
const NEW = 'Lantern%Moth?River41';

describe('accounts', () => {
  let t: TestApp;
  const before = { ...config };

  beforeEach(async () => {
    devEmailOutbox.length = 0;
    Object.assign(config, {
      appBaseUrl: 'http://localhost:3001',
      apiBaseUrl: 'http://localhost:3001',
      githubClientId: 'gh-id',
      githubClientSecret: 'gh-secret',
      googleClientId: 'google-id',
      googleClientSecret: 'google-secret',
      mainDatabaseUrl: '',
    });
    t = await startTestApp();
  });
  afterEach(async () => {
    await t.close();
    vi.unstubAllGlobals();
    Object.assign(config, before);
  });

  const login = (email: string, password: string) => t.call('POST', '/api/auth/login', { email, password });
  const isSignedIn = async (cookies: Record<string, string>) =>
    Boolean((await t.call('GET', '/api/auth/me', undefined, { id: '', cookies })).body.user);

  describe('passwords', () => {
    it('resets a forgotten password once, with the link from the email, and signs out everywhere', async () => {
      const me = await t.person({ email: 'me@gmail.com', passwordHash: await hashPassword(OLD) });
      const asked = await t.call('POST', '/api/auth/forgot-password', { email: ' Me@Gmail.com ' });
      const unknown = await t.call('POST', '/api/auth/forgot-password', { email: 'nobody@gmail.com' });
      expect(unknown).toMatchObject({ status: 200, body: asked.body });
      expect(devEmailOutbox.map((mail) => mail.to)).toEqual(['me@gmail.com']);

      const link = new URL(devEmailOutbox[0].text.match(/http\S+/)![0]);
      expect(link.origin + link.pathname).toBe('http://localhost:3001/reset-password');
      const token = link.searchParams.get('token')!;
      expect((await t.call('POST', '/api/auth/reset-password', { token, password: 'password123' })).status).toBe(400);
      expect((await t.call('POST', '/api/auth/reset-password', { token: `${token.slice(0, -4)}0000`, password: NEW })).status).toBe(400);
      expect((await t.call('POST', '/api/auth/reset-password', { token, password: NEW })).status).toBe(200);
      expect((await t.call('POST', '/api/auth/reset-password', { token, password: OLD })).status).toBe(400);

      expect(await isSignedIn(me.cookies)).toBe(false);
      expect((await login('me@gmail.com', OLD)).status).toBe(401);
      expect((await login('me@gmail.com', NEW)).status).toBe(200);
    });

    it('refuses a reset link after an hour', async () => {
      await t.person({ email: 'me@gmail.com', passwordHash: await hashPassword(OLD) });
      await t.call('POST', '/api/auth/forgot-password', { email: 'me@gmail.com' });
      await t.ctx.db.update(authTokens).set({ expiresAt: new Date(Date.now() - 1000).toISOString() });
      const token = devEmailOutbox[0].text.match(/token=(\w+)/)![1];
      expect((await t.call('POST', '/api/auth/reset-password', { token, password: NEW })).status).toBe(400);
    });

    it('changes a password only with the old one, and signs out the other devices', async () => {
      const me = await t.person({ email: 'me@gmail.com', passwordHash: await hashPassword(OLD) });
      const phone = await t.signInAgain(me);
      const change = (currentPassword: string, newPassword: string) =>
        t.call('POST', '/api/auth/change-password', { currentPassword, newPassword }, me);
      expect((await change('wrong', NEW)).status).toBe(401);
      expect((await change(OLD, 'password123')).status).toBe(400);
      expect((await change(OLD, NEW)).status).toBe(200);
      expect(await isSignedIn(me.cookies)).toBe(true);
      expect(await isSignedIn(phone.cookies)).toBe(false);
      expect((await login('me@gmail.com', NEW)).status).toBe(200);
    });

    it('gives the same answer for a wrong password and an account that does not exist', async () => {
      await t.person({ email: 'me@gmail.com', passwordHash: await hashPassword(OLD) });
      const wrong = await login('me@gmail.com', NEW);
      const unknown = await login('nobody@gmail.com', NEW);
      expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body]);
    });

    it('stops someone who keeps guessing', async () => {
      const answers = [];
      for (let i = 0; i < 21; i += 1) answers.push((await login('not-an-email', 'x')).status);
      expect(answers.slice(0, 20)).toEqual(Array(20).fill(400));
      expect(answers[20]).toBe(429);
    });
  });

  describe('sessions', () => {
    it('ends one session on log out, and does not accept an expired one', async () => {
      const me = await t.person();
      const phone = await t.signInAgain(me);
      const out = await t.call('POST', '/api/auth/logout', undefined, me);
      expect(out.cookies).toMatchObject({ vigilante_sid: '', vigilante_csrf: '' });
      expect(await isSignedIn(me.cookies)).toBe(false);
      expect(await isSignedIn(phone.cookies)).toBe(true);
      await t.ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000).toISOString() });
      expect(await isSignedIn(phone.cookies)).toBe(false);
    });

    it('marks cookies "secure" when the app is opened over https, and not in a tunnel to localhost', async () => {
      await t.person({ email: 'me@gmail.com', passwordHash: await hashPassword(OLD) });
      const cookiesOf = async () => {
        const res = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'me@gmail.com', password: OLD } });
        return String(res.headers['set-cookie']);
      };
      expect(await cookiesOf()).toContain('HttpOnly');
      expect(await cookiesOf()).not.toContain('Secure');
      config.appBaseUrl = 'https://vigilante.example';
      expect(await cookiesOf()).toContain('Secure');
    });

    it('asks for a sign-in on every page that shows data', async () => {
      for (const url of ['/api/repositories', '/api/integrations', '/api/github/repos', '/api/shifts', '/api/pull-requests', '/api/reports', '/api/notifications', '/api/settings/preferences', '/api/developer-mode/config', '/api/engine/status', '/api/prescans/latest']) {
        expect([url, (await t.call('GET', url)).status]).toEqual([url, 401]);
      }
    });
  });

  describe('signing in with GitHub', () => {
    let calls: FakeCall[];
    const profile = { id: 7, login: 'octo', name: 'Octo', avatar_url: 'https://img.test/7', email: 'Octo@Gmail.com' };

    function github(web: FakeWeb = {}) {
      const fake = fakeFetch({
        'POST github.com/login/oauth/access_token': { access_token: 'gho_token_1234' },
        'GET api.github.com/user': profile,
        'GET api.github.com/user/repos': [
          { id: 1, name: 'theirs', full_name: 'team/theirs', owner: { login: 'team' }, default_branch: 'main', private: false },
          { id: 2, name: 'mine', full_name: 'octo/mine', owner: { login: 'octo' }, default_branch: 'trunk', private: true },
        ],
        ...web,
      });
      calls = fake.calls;
      vi.stubGlobal('fetch', fake.fetch);
    }

    async function signIn(as?: Awaited<ReturnType<TestApp['person']>>) {
      const start = await t.call('GET', '/api/auth/github');
      const to = new URL(start.location);
      expect(to.origin).toBe('https://github.com');
      expect(to.searchParams.get('redirect_uri')).toBe('http://localhost:3001/api/auth/github/callback');
      return t.call('GET', `/api/auth/github/callback?code=c1&state=${to.searchParams.get('state')}`, undefined, as);
    }

    it('makes an account, keeps the token encrypted and suggests an own repository', async () => {
      github();
      const res = await signIn();
      expect(res.location).toBe('http://localhost:3001/dashboard');
      const me = (await t.call('GET', '/api/auth/me', undefined, { id: '', cookies: res.cookies })).body.user;
      expect(me).toMatchObject({ email: 'octo@gmail.com', githubUsername: 'octo', defaultGithubOwner: 'octo', hasPassword: false });

      const [saved] = await t.ctx.db.select().from(encryptedCredentials);
      expect(JSON.stringify(saved)).not.toContain('gho_token_1234');
      expect(decryptSecret(saved)).toBe('gho_token_1234');
      expect(await t.ctx.db.select().from(repositories)).toMatchObject([{ fullName: 'octo/mine', selectedBranch: 'trunk' }]);

      // The same person again: no second account
      expect((await signIn()).location).toBe('http://localhost:3001/dashboard');
      expect(await t.ctx.db.select().from(users)).toHaveLength(1);
      expect(await t.ctx.db.select().from(encryptedCredentials)).toHaveLength(1);
    });

    it('connects GitHub to the account that is signed in', async () => {
      github();
      const me = await t.person({ email: 'me@gmail.com' });
      expect((await signIn(me)).cookies).toEqual({});
      expect(await t.ctx.db.select().from(users)).toMatchObject([{ email: 'me@gmail.com', githubUsername: 'octo' }]);
      const other = await t.person();
      expect((await signIn(other)).location).toContain('error=github_already_linked');
    });

    it('never signs into an existing account because the email matches', async () => {
      github();
      await t.person({ email: 'octo@gmail.com' });
      const res = await signIn();
      expect(res.location).toContain('error=github_email_in_use');
      expect(res.cookies).toEqual({});
      expect(await t.ctx.db.select().from(encryptedCredentials)).toEqual([]);
    });

    it('refuses answers it did not ask for, twice, or without permission', async () => {
      github();
      const at = (query: string) => t.call('GET', `/api/auth/github/callback?${query}`);
      expect((await at('error=access_denied')).location).toContain('error=github_denied');
      expect((await at('code=c1&state=made-up')).location).toContain('error=github_state_invalid');
      const state = new URL((await t.call('GET', '/api/auth/github')).location).searchParams.get('state');
      await at(`code=c1&state=${state}`);
      expect((await at(`code=c1&state=${state}`)).location).toContain('error=github_state_invalid');
      expect(calls.filter((call) => call.key.includes('access_token'))).toHaveLength(1);
    });

    it('goes back to the sign-in page when GitHub fails', async () => {
      github({ 'POST github.com/login/oauth/access_token': { error_description: 'bad code' } });
      expect((await signIn()).location).toContain('error=github_oauth_failed');
      expect(await t.ctx.db.select().from(users)).toEqual([]);
    });
  });

  describe('signing in with Google', () => {
    async function signIn(profile: object) {
      vi.stubGlobal(
        'fetch',
        fakeFetch({
          'POST oauth2.googleapis.com/token': { access_token: 'ya29' },
          'GET openidconnect.googleapis.com/v1/userinfo': profile,
        }).fetch,
      );
      const state = new URL((await t.call('GET', '/api/auth/google')).location).searchParams.get('state');
      return t.call('GET', `/api/auth/google/callback?code=c&state=${state}`);
    }

    it('joins the account with the same email only when Google has checked that email', async () => {
      const me = await t.person({ email: 'me@gmail.com' });
      await signIn({ sub: 'g-1', email: 'me@gmail.com', email_verified: false, name: 'Stranger' });
      const [mine] = await t.ctx.db.select().from(users).where(eq(users.id, me.id));
      expect(mine.googleUserId).toBeNull();

      await signIn({ sub: 'g-2', email: 'Me@gmail.com', email_verified: true, name: 'Me' });
      const [joined] = await t.ctx.db.select().from(users).where(eq(users.id, me.id));
      expect(joined.googleUserId).toBe('g-2');
      expect(await t.ctx.db.select().from(users)).toHaveLength(2);
    });
  });

  it('deletes an account with everything it saved, and nobody else\'s', async () => {
    const me = await t.person();
    const other = await t.person();
    for (const person of [me, other]) {
      const now = new Date().toISOString();
      await t.ctx.db.insert(encryptedCredentials).values({ id: `cred-${person.id}`, userId: person.id, kind: 'sonarqube', updatedAt: now, ...encryptSecret('sonar-1234') });
      expect((await t.call('POST', '/api/repositories', { githubOwner: 'me', githubName: 'app' }, person)).status).toBe(201);
    }
    expect((await t.call('DELETE', '/api/auth/account', undefined, { ...me, cookies: { ...me.cookies, vigilante_csrf: 'x' } })).status).toBe(403);
    expect((await t.call('DELETE', '/api/auth/account', undefined, me)).status).toBe(200);
    expect(await isSignedIn(me.cookies)).toBe(false);
    for (const table of [users, encryptedCredentials, repositories, sessions]) {
      expect(await t.ctx.db.select().from(table)).toHaveLength(1);
    }
    expect(await isSignedIn(other.cookies)).toBe(true);
  });
});
