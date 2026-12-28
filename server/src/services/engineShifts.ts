import type { PoolClient } from 'pg';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { config } from '../config.js';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, nightShifts, repositories } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { enginePool, getMainEngineStatus, loadEngineModule } from './mainEngineBridge.js';
import { findSonarOrganization } from './sonarqube.js';

/** Something the user has to put right before a shift can start. The message says what. */
export class ShiftBlocked extends Error {
  constructor(
    public status: 400 | 409 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

type RepositoryRow = typeof repositories.$inferSelect;
type CredentialRow = typeof encryptedCredentials.$inferSelect;

/** Everything the server needs to know about a repository. */
export interface Connection {
  repo: string;
  branch: string;
  sonarProjectKey: string;
  sonarOrganization: string;
  githubToken: CredentialRow;
  sonarToken: CredentialRow;
}

export interface ShiftPreview {
  analysed: boolean;
  /** SonarQube's Automatic Analysis is on, so it refuses the server's scans. */
  scansItself: boolean;
  found: number;
  qualifying: number;
  files: Array<{
    file: string;
    issues: Array<{ key: string; rule: string; message: string; line: number }>;
  }>;
  unsafeByReason: Record<string, number>;
  notAllowed: Array<{ rule: string; count: number }>;
}

export interface ShiftChoices {
  allowedRules: string[];
  excludedFiles: string[];
}

export const AUTOMATIC_ANALYSIS_WARNING =
  "SonarQube's Automatic Analysis is on for this project, so it refuses your server's scans and no fix can be checked. Turn it off in SonarQube, under Administration > Analysis Method of the project.";

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The project key SonarQube Cloud itself gives a repository. */
export function defaultSonarProjectKey(repo: Pick<RepositoryRow, 'githubOwner' | 'githubName'>): string {
  return `${repo.githubOwner}_${repo.githubName}`;
}

/** Collects the repository's settings and saved keys, and names the first thing that is missing. */
export async function connectionFor(db: VigilanteDb, repo: RepositoryRow): Promise<Connection> {
  const creds = await db
    .select()
    .from(encryptedCredentials)
    .where(
      and(
        eq(encryptedCredentials.userId, repo.userId),
        inArray(encryptedCredentials.kind, ['github_oauth', 'sonarqube']),
      ),
    );
  const githubToken = creds.find((c) => c.kind === 'github_oauth');
  const sonarToken = creds.find((c) => c.kind === 'sonarqube');
  if (!githubToken) throw new ShiftBlocked(400, 'Connect GitHub in Repositories first.');
  if (!sonarToken) throw new ShiftBlocked(400, 'Connect SonarQube Cloud in Repositories first.');

  const sonarProjectKey = repo.sonarProjectKey || defaultSonarProjectKey(repo);
  const sonarOrganization =
    repo.sonarOrg || (await findSonarOrganization(decryptSecret(sonarToken), sonarProjectKey));
  if (!sonarOrganization) {
    throw new ShiftBlocked(
      400,
      `Add the SonarQube organization of ${repo.fullName} in Repositories. It could not be found with your token.`,
    );
  }
  return {
    repo: repo.fullName,
    branch: repo.selectedBranch,
    sonarProjectKey,
    sonarOrganization,
    githubToken,
    sonarToken,
  };
}

/** What a shift with these choices would fix, by the server's own rules. */
export async function previewShift(connection: Connection, choices: ShiftChoices): Promise<ShiftPreview> {
  const engine = await loadEngineModule<{
    previewShift: (args: {
      sonar: { hostUrl: string; token: string; organization: string; projectKey: string };
      answers: ShiftChoices;
    }) => Promise<ShiftPreview>;
  }>('src/control/preview.js');
  try {
    return await engine.previewShift({
      sonar: {
        hostUrl: config.sonarHostUrl,
        token: decryptSecret(connection.sonarToken),
        organization: connection.sonarOrganization,
        projectKey: connection.sonarProjectKey,
      },
      answers: choices,
    });
  } catch (err) {
    throw new ShiftBlocked(502, `SonarQube could not be checked: ${messageOf(err)}`);
  }
}

/** Reasons to think twice before starting. An empty list means the shift has work and a server to do it. */
export async function shiftWarnings(preview: ShiftPreview): Promise<string[]> {
  const warnings: string[] = [];
  if (preview.analysed && preview.qualifying === 0) {
    const offRules = preview.notAllowed.map(({ rule, count }) => `${rule} (${count})`).join(', ');
    const why = preview.found === 0 ? 'SonarQube reports no open maintainability issues.' : `None of the ${preview.found} open issues match your rules and files.`;
    warnings.push(
      `This shift would fix nothing. ${why}${offRules ? ` Rules with issues that are switched off: ${offRules}.` : ''}`,
    );
  }
  if (preview.scansItself) {
    warnings.push(AUTOMATIC_ANALYSIS_WARNING);
  }
  const engine = await getMainEngineStatus();
  if (engine.postgresConnected) {
    const online = engine.workers.filter((w) => w.online);
    if (online.length === 0) {
      warnings.push('No worker is running on your server. The shift would wait until one is started.');
    } else if (!online.some((w) => w.tirionOk)) {
      warnings.push('The fixing tool (Tirion) is not signed in on your server, so no fix can be made.');
    }
  }
  return warnings;
}

/** The engine never fixes these on its own, whatever a repository allows. */
export async function forbiddenRules(rules: string[]): Promise<string[]> {
  const { loadRules } = await loadEngineModule<{ loadRules: () => Promise<{ deny: string[] }> }>(
    'src/control/rules.js',
  );
  const { deny } = await loadRules();
  return rules.filter((rule) => deny.includes(rule));
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = enginePool();
  if (!pool) throw new ShiftBlocked(503, 'No server is set up. Set MAIN_DATABASE_URL to the database of your Vigilante server.');
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    throw new ShiftBlocked(503, `Your Vigilante server cannot be reached: ${messageOf(err)}`);
  }
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function secretColumn({ ciphertext, iv, authTag }: CredentialRow): string {
  return JSON.stringify({ ciphertext, iv, authTag });
}

/** Hands a shift to the server: saves the connection and starts the job. Returns the job's id. */
export async function startEngineShift(input: {
  connection: Connection;
  choices: ShiftChoices;
  windowMinutes: number;
  budgetLimitUsd: number;
  maxPullRequests: number;
}): Promise<string> {
  const { connection } = input;
  if (!config.encryptionKeyIsSet) {
    throw new ShiftBlocked(503, 'Set ENCRYPTION_MASTER_KEY to the same value for the app and the server. The server needs it to read your saved keys.');
  }
  return inTransaction(async (client) => {
    const { rows: tables } = await client.query<{ ready: boolean }>(
      `SELECT to_regclass('connections') IS NOT NULL AS ready`,
    );
    if (!tables[0]?.ready) {
      throw new ShiftBlocked(503, "The server's database needs an update first. Use Run migrations on the dashboard.");
    }
    // Saving the connection locks its row, so two starts at the same moment cannot both pass the check below.
    await client.query(
      `INSERT INTO connections (repo, branch, sonar_project_key, sonar_organization, github_token, sonar_token)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
       ON CONFLICT (repo) DO UPDATE SET branch = EXCLUDED.branch, sonar_project_key = EXCLUDED.sonar_project_key,
         sonar_organization = EXCLUDED.sonar_organization, github_token = EXCLUDED.github_token,
         sonar_token = EXCLUDED.sonar_token, updated_at = now()`,
      [
        connection.repo,
        connection.branch,
        connection.sonarProjectKey,
        connection.sonarOrganization,
        secretColumn(connection.githubToken),
        secretColumn(connection.sonarToken),
      ],
    );
    const { rows: running } = await client.query(
      `SELECT 1 FROM jobs WHERE repo = $1 AND status = 'running' LIMIT 1`,
      [connection.repo],
    );
    if (running.length > 0) {
      throw new ShiftBlocked(409, `A shift is already running on ${connection.repo}.`);
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO jobs (repo, window_start, window_end, budget_usd, answers, status)
       VALUES ($1, now(), now() + make_interval(mins => $2), $3, $4::jsonb, 'running')
       RETURNING id::text`,
      [
        connection.repo,
        input.windowMinutes,
        input.budgetLimitUsd,
        JSON.stringify({
          branch: connection.branch,
          allowedRules: input.choices.allowedRules,
          excludedFiles: input.choices.excludedFiles,
          maxOpenPrs: input.maxPullRequests,
          source: 'vigilante-ui',
        }),
      ],
    );
    await client.query(`INSERT INTO events (job_id, kind) VALUES ($1, 'job_start')`, [rows[0].id]);
    return rows[0].id;
  });
}

/** Removes the user's keys from the server. The next shift saves them there again. */
export async function forgetConnections(db: VigilanteDb, userId: string): Promise<void> {
  const used = await db
    .selectDistinct({ fullName: repositories.fullName })
    .from(nightShifts)
    .innerJoin(repositories, eq(repositories.id, nightShifts.repositoryId))
    .where(and(eq(nightShifts.userId, userId), isNotNull(nightShifts.mainJobId)));
  // Only a shift puts keys on the server.
  if (used.length === 0) return;
  const repos = used.map((r) => r.fullName);
  await inTransaction(async (client) => {
    const { rows: running } = await client.query<{ repo: string }>(
      `SELECT repo FROM jobs WHERE repo = ANY($1::text[]) AND status = 'running' LIMIT 1`,
      [repos],
    );
    if (running[0]) {
      throw new ShiftBlocked(409, `A shift is still running on ${running[0].repo} and needs these keys. Stop it first.`);
    }
    await client.query('DELETE FROM connections WHERE repo = ANY($1::text[])', [repos]);
  });
}

/** Stops a job. Its workers finish the step they are on. */
export async function stopEngineShift(jobId: string): Promise<void> {
  await inTransaction(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE jobs SET status = 'stopped', stop_reason = 'user_safe_stop'
       WHERE id = $1 AND status IN ('pending', 'submitted', 'running')`,
      [jobId],
    );
    if (rowCount) {
      await client.query(
        `INSERT INTO events (job_id, kind, detail) VALUES ($1, 'job_stopped', '{"reason":"user_safe_stop"}')`,
        [jobId],
      );
    }
  });
}
