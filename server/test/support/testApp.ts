import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { createDatabase, type DbContext } from '../../src/db/index.js';
import { users } from '../../src/db/schema.js';
import { createUserSession } from '../../src/routes/auth.js';
import type { ShiftMirror } from '../../src/services/shiftMirror.js';

/** Test support, not a test: the whole app on an empty database in memory, and people who use it. */

export interface Person {
  id: string;
  /** Session and CSRF cookies, as a browser would hold them. */
  cookies: Record<string, string>;
}

export interface Answer {
  status: number;
  body: any;
  text: string;
  location: string;
  cookies: Record<string, string>;
}

export interface TestApp {
  ctx: DbContext;
  app: FastifyInstance;
  mirror: ShiftMirror;
  /** Adds an account and signs it in. */
  person: (fields?: Partial<typeof users.$inferInsert>) => Promise<Person>;
  /** Another session of the same account. */
  signInAgain: (person: Person) => Promise<Person>;
  call: (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, as?: Person) => Promise<Answer>;
  close: () => Promise<void>;
}

function readCookies(header: string | string[] | undefined): Record<string, string> {
  const list = header === undefined ? [] : [header].flat();
  return Object.fromEntries(list.map((cookie) => cookie.split(';')[0].split('=') as [string, string]));
}

export async function startTestApp(): Promise<TestApp> {
  const ctx = createDatabase(':memory:');
  const { app, mirror } = await buildApp(ctx.db);

  async function session(id: string): Promise<Person> {
    const { rawToken, csrfToken } = await createUserSession(ctx.db, id, false);
    return { id, cookies: { vigilante_sid: rawToken, vigilante_csrf: csrfToken } };
  }

  return {
    ctx,
    app,
    mirror,
    async person(fields = {}) {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      await ctx.db.insert(users).values({ id, email: `${id.slice(0, 8)}@gmail.com`, gmailVerifiedAt: now, displayName: 'Me', createdAt: now, ...fields });
      return session(id);
    },
    signInAgain: (person) => session(person.id),
    async call(method, url, payload, as) {
      const res = await app.inject({
        method,
        url,
        ...(as ? { cookies: as.cookies, headers: { 'x-csrf-token': as.cookies.vigilante_csrf } } : {}),
        ...(payload ? { payload } : {}),
      });
      const isJson = String(res.headers['content-type']).includes('application/json');
      return {
        status: res.statusCode,
        body: isJson ? res.json() : null,
        text: res.body,
        location: String(res.headers.location ?? ''),
        cookies: readCookies(res.headers['set-cookie']),
      };
    },
    async close() {
      await app.close();
      ctx.sqlite.close();
    },
  };
}

/** Answers for outside services, by "METHOD host/path". A call that has none fails the test's request with 404. */
export type FakeWeb = Record<string, unknown | ((request: { url: URL; body: string; headers: Headers }) => Response | unknown)>;

export interface FakeCall {
  key: string;
  body: string;
  headers: Headers;
}

export function fakeFetch(web: FakeWeb): { fetch: typeof fetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fake = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const key = `${(init.method ?? 'GET').toUpperCase()} ${url.host}${url.pathname}`;
    const call = { key, body: String(init.body ?? ''), headers: new Headers(init.headers) };
    calls.push(call);
    const known = web[key];
    const answer = typeof known === 'function' ? known({ url, ...call }) : known;
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify(answer ?? {}), { status: answer === undefined ? 404 : 200 });
  };
  return { fetch: fake as typeof fetch, calls };
}
