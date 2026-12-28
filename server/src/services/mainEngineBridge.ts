import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { config } from '../config.js';

export interface MainEngineStatus {
  engineDir: string | null;
  engineSource: 'env' | 'embedded_engine' | 'missing';
  scriptsPresent: boolean;
  databaseConfigured: boolean;
  postgresConnected: boolean;
  migrationsApplied: string[];
  mode: 'main_postgres_live' | 'offline';
  activeMainJob: {
    id: string;
    repo: string;
    status: string;
    windowStart: string;
    windowEnd: string;
    budgetUsd: number;
    stopReason: string | null;
    createdAt: string;
    tasksTotal: number;
    tasksDone: number;
    /** Finished fixes that wait for a review as a pull request. */
    pullRequests: number;
  } | null;
  workers: Array<{
    id: string;
    host: string | null;
    lastSeen: string;
    online: boolean;
    tirionOk: boolean;
    vortexOk: boolean;
  }>;
  recentTasks: Array<{
    id: string;
    file: string;
    status: string;
    step: string | null;
    attempts: number;
    prUrl: string | null;
    costUsd: number | null;
  }>;
  recentEvents: Array<{
    id: string;
    kind: string;
    worker: string | null;
    at: string;
  }>;
  runLogs: string[];
  note: string;
}

/** A worker writes a sign of life every few seconds; the engine counts it as gone after this long. */
const WORKER_ONLINE_SECONDS = 60;

const REQUIRED_SCRIPTS = [
  'src/control/prescan.js',
  'src/control/jobCli.js',
  'src/control/scheduler.js',
  'src/control/planner.js',
  'src/control/reporter.js',
  'src/worker/main.js',
  'src/shared/migrate.js',
];

function isValidEngineDir(dir: string): boolean {
  if (!dir || !fs.existsSync(dir)) return false;
  return fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src/control/jobCli.js'));
}

/** Finds the engine's folder: MAIN_ENGINE_DIR, or ./engine of this repository. */
export function resolveMainEngineDir(): {
  dir: string | null;
  source: MainEngineStatus['engineSource'];
} {
  if (config.mainEngineDir && isValidEngineDir(config.mainEngineDir)) {
    return { dir: path.resolve(config.mainEngineDir), source: 'env' };
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'engine'),
    path.resolve(process.cwd(), '../engine'),
    path.resolve(here, '../../../engine'),
  ];
  for (const candidate of candidates) {
    if (isValidEngineDir(candidate)) {
      return { dir: candidate, source: 'embedded_engine' };
    }
  }

  return { dir: null, source: 'missing' };
}

function listRunLogs(engineDir: string | null): string[] {
  if (!engineDir) return [];
  const runsDir = path.join(engineDir, 'runs');
  if (!fs.existsSync(runsDir)) return [];
  return fs
    .readdirSync(runsDir)
    .filter((f) => f.endsWith('.log') || f.endsWith('.md') || f.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, 8);
}

let openPool: { url: string; pool: Pool } | null = null;

/** The connection to the engine's database, with a short timeout so an unreachable server never blocks the app. */
export function enginePool(): Pool | null {
  const url = config.mainDatabaseUrl;
  if (openPool?.url === url) return openPool.pool;
  void closeEnginePool();
  if (!url) return null;
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000,
    max: 4,
  });
  // An idle connection dies when the server restarts. The next query opens a new one.
  pool.on('error', () => undefined);
  openPool = { url, pool };
  return pool;
}

export async function closeEnginePool(): Promise<void> {
  const closing = openPool?.pool;
  openPool = null;
  await closing?.end();
}

/** Loads a module of the engine, so the app and the server share one implementation. */
export async function loadEngineModule<T>(file: string): Promise<T> {
  const { dir } = resolveMainEngineDir();
  if (!dir) throw new Error('The engine folder is missing. Set MAIN_ENGINE_DIR.');
  return (await import(pathToFileURL(path.join(dir, file)).href)) as T;
}

/** Whether any shift is running on the server, also one that was started from its command line. */
export async function engineIsRunning(): Promise<boolean> {
  const pool = enginePool();
  if (!pool) return false;
  const asked = pool
    .query<{ running: boolean }>(`SELECT EXISTS (SELECT 1 FROM jobs WHERE status = 'running') AS running`)
    .then(({ rows }) => Boolean(rows[0]?.running))
    .catch(() => false);
  // Every page asks for this, so a server that does not answer must not hold the pages up.
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), 1000);
  });
  return Promise.race([asked, gaveUp]).finally(() => clearTimeout(timer));
}

/** Checks connectivity and state of the origin/main PostgreSQL + Omega + Tirion engine. */
export async function getMainEngineStatus(): Promise<MainEngineStatus> {
  const resolved = resolveMainEngineDir();
  const scriptsPresent =
    Boolean(resolved.dir) &&
    REQUIRED_SCRIPTS.every((rel) => fs.existsSync(path.join(resolved.dir!, rel)));
  const runLogs = listRunLogs(resolved.dir);

  const baseStatus: MainEngineStatus = {
    engineDir: resolved.dir,
    engineSource: resolved.source,
    scriptsPresent,
    databaseConfigured: Boolean(config.mainDatabaseUrl),
    postgresConnected: false,
    migrationsApplied: [],
    mode: 'offline',
    activeMainJob: null,
    workers: [],
    recentTasks: [],
    recentEvents: [],
    runLogs,
    note: '',
  };

  if (!config.mainDatabaseUrl) {
    baseStatus.note =
      'Set MAIN_DATABASE_URL to the database of your Vigilante server. Shifts run there.';
    return baseStatus;
  }

  const pool = enginePool();
  if (!pool) return baseStatus;

  try {
    await pool.query('SELECT 1');
    baseStatus.postgresConnected = true;

    const migTable = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('schema_migrations') IS NOT NULL AS exists`,
    );
    if (migTable.rows[0]?.exists) {
      const migs = await pool.query<{ version: string }>(
        `SELECT version FROM schema_migrations ORDER BY version ASC`,
      );
      baseStatus.migrationsApplied = migs.rows.map((r) => r.version);
    }

    const jobsTable = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('jobs') IS NOT NULL AS exists`,
    );
    if (!jobsTable.rows[0]?.exists) {
      baseStatus.note =
        'PostgreSQL connected, but main schema migrations have not been applied yet. Click Run Migrations to initialize jobs/tasks/workers tables.';
      return baseStatus;
    }

    baseStatus.mode = 'main_postgres_live';
    baseStatus.note = 'Connected to main PostgreSQL control plane (Omega + Tirion backend live).';

    const jobRes = await pool.query<{
      id: string;
      repo: string;
      status: string;
      window_start: string;
      window_end: string;
      budget_usd: string | number;
      stop_reason: string | null;
      created_at: string;
      tasks_total: number;
      tasks_done: number;
      pull_requests: number;
    }>(
      `SELECT j.id::text, j.repo, j.status, j.window_start::text, j.window_end::text, j.budget_usd, j.stop_reason, j.created_at::text,
              count(t.id)::int AS tasks_total,
              (count(t.id) FILTER (WHERE t.status = 'done'))::int AS tasks_done,
              (count(t.id) FILTER (WHERE t.status = 'done' AND t.pr_url IS NOT NULL))::int AS pull_requests
       FROM (SELECT * FROM jobs ORDER BY id DESC LIMIT 1) j
       LEFT JOIN tasks t ON t.job_id = j.id
       GROUP BY j.id, j.repo, j.status, j.window_start, j.window_end, j.budget_usd, j.stop_reason, j.created_at`,
    );

    const latestJob = jobRes.rows[0];
    if (latestJob) {
      baseStatus.activeMainJob = {
        id: latestJob.id,
        repo: latestJob.repo,
        status: latestJob.status,
        windowStart: latestJob.window_start,
        windowEnd: latestJob.window_end,
        budgetUsd: Number(latestJob.budget_usd),
        stopReason: latestJob.stop_reason,
        createdAt: latestJob.created_at,
        tasksTotal: latestJob.tasks_total,
        tasksDone: latestJob.tasks_done,
        pullRequests: latestJob.pull_requests,
      };
    }

    const workersRes = await pool.query<{
      id: string;
      host: string | null;
      last_seen: string;
      online: boolean;
      tirion_ok: boolean;
      vortex_ok: boolean;
    }>(
      `SELECT id, host, last_seen::text, last_seen > now() - interval '${WORKER_ONLINE_SECONDS} seconds' AS online, tirion_ok, vortex_ok
       FROM workers ORDER BY last_seen DESC LIMIT 10`,
    );
    baseStatus.workers = workersRes.rows.map((w) => ({
      id: w.id,
      host: w.host,
      lastSeen: w.last_seen,
      online: w.online,
      tirionOk: Boolean(w.tirion_ok),
      vortexOk: Boolean(w.vortex_ok),
    }));

    const tasksRes = await pool.query<{
      id: string;
      file: string;
      status: string;
      step: string | null;
      attempts: number;
      pr_url: string | null;
      cost_usd: string | number | null;
    }>(
      `SELECT id::text, file, status, step, attempts, pr_url, cost_usd
       FROM tasks
       ORDER BY updated_at DESC
       LIMIT 12`,
    );
    baseStatus.recentTasks = tasksRes.rows.map((t) => ({
      id: t.id,
      file: t.file,
      status: t.status,
      step: t.step,
      attempts: Number(t.attempts),
      prUrl: t.pr_url,
      costUsd: t.cost_usd !== null ? Number(t.cost_usd) : null,
    }));

    const eventsRes = await pool.query<{
      id: string;
      kind: string;
      worker: string | null;
      at: string;
    }>(`SELECT id::text, kind, worker, at::text FROM events ORDER BY id DESC LIMIT 12`);
    baseStatus.recentEvents = eventsRes.rows;

    return baseStatus;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach PostgreSQL';
    baseStatus.note = `Your Vigilante server cannot be reached (${message}). No shift can start until it is back.`;
    return baseStatus;
  }
}

/** Runs origin/main db/migrations/*.sql against MAIN_DATABASE_URL using main's migrate module. */
export async function runMainMigrations(): Promise<{ applied: string[]; count: number }> {
  const { dir } = resolveMainEngineDir();
  if (!dir) {
    throw new Error('Main engine directory not found.');
  }
  const pool = enginePool();
  if (!pool) {
    throw new Error('MAIN_DATABASE_URL is not set.');
  }

  const { migrate } = await loadEngineModule<{
    migrate: (p: Pool, opts?: { dir?: string }) => Promise<string[]>;
  }>('src/shared/migrate.js');
  const applied = await migrate(pool, { dir: path.join(dir, 'db/migrations') });
  return { applied, count: applied.length };
}

export interface MainEngineProofResult {
  summary: {
    jobId: string;
    repo: string;
    status: string;
    stopReason: string | null;
    budgetUsd: number;
    totalCostUsd: number;
    earliestTimestamp: string | null;
    latestTimestamp: string | null;
    elapsedMs: number;
    elapsedHours: number;
    reachedSixHours: boolean;
    eventCount: number;
    logHeartbeatCount: number;
    workerCount: number;
    taskCounts: Record<string, number>;
    prsOpened: Array<{ id: string; file: string; prUrl: string }>;
  };
  markdown: string;
}

/** Generates a submission-ready continuous runtime proof from the connected main PostgreSQL database. */
export async function getMainEngineProof(jobId?: string): Promise<MainEngineProofResult> {
  const pool = enginePool();
  if (!pool) {
    throw new Error('MAIN_DATABASE_URL is not configured.');
  }

  const jobRes = jobId
    ? await pool.query(`SELECT * FROM jobs WHERE id = $1 LIMIT 1`, [Number(jobId)])
    : await pool.query(`SELECT * FROM jobs ORDER BY id DESC LIMIT 1`);
  const job = jobRes.rows[0];
  if (!job) {
    throw new Error(jobId ? `Job #${jobId} not found in PostgreSQL.` : 'No jobs found in PostgreSQL yet.');
  }

  const [tasksRes, eventsRes, workersRes] = await Promise.all([
    pool.query(
      `SELECT id, file, status, step, attempts, pr_url, cost_usd, updated_at FROM tasks WHERE job_id = $1 ORDER BY id ASC`,
      [job.id],
    ),
    pool.query(`SELECT id, kind, worker, at FROM events WHERE job_id = $1 ORDER BY id ASC`, [job.id]),
    pool.query(`SELECT id, host, last_seen, tirion_ok, vortex_ok FROM workers`),
  ]);

  const mod = await loadEngineModule<{
    buildProofReport: (input: Record<string, unknown>) => MainEngineProofResult['summary'];
    formatProofMarkdown: (summary: MainEngineProofResult['summary']) => string;
  }>('scripts/export-run-proof.js');

  const summary = mod.buildProofReport({
    job,
    tasks: tasksRes.rows,
    events: eventsRes.rows,
    workers: workersRes.rows,
  });
  const markdown = mod.formatProofMarkdown(summary);
  return { summary, markdown };
}
