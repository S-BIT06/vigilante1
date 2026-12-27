// @ts-check
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineHarness } from "@future-agi/omega-sdk";
import { defineSchedulerAgent } from "../agents/schedulerAgent.js";
import { sandboxFor } from "../sandbox/workspaceOnlyProvider.js";
import { loadConfig } from "../shared/config.js";
import { runReporterAgent } from "../agents/reporterAgent.js";
import { loadJobConfig } from "../shared/connections.js";
import { claimPlanRun, claimReportRun, createPool, databaseNow, jobSpend, listJobsNeedingReport, listLeftovers, listRunningJobs, recordEvent, releasePlanRun, releaseReportRun, stopJob } from "../shared/db.js";
import { createGithub } from "../shared/github.js";
import { createLogger } from "../shared/logger.js";
import { redact } from "../shared/redact.js";
import { createSonarClient } from "../shared/sonar.js";
import { sleepUnlessAborted } from "../shared/time.js";
import { closeTaskPrs } from "../worker/openPr.js";
import { createScanner } from "../worker/sonarScan.js";
import { createTargetRepo } from "../worker/targetRepo.js";
import { findEarlierWork } from "./earlierWork.js";
import { plan } from "./planner.js";
import { createTirionSummarizer } from "./reportSummary.js";
import { loadRules, rulesForJob } from "./rules.js";

/**
 * The control process (docs/ARCHITECTURE.md sections 3, 4 and 6). For every running job it
 *  - runs the Planner when the job starts and then once per hour inside the window,
 *  - stops the job at the end of its window ('window_end') and when the budget is spent ('budget'),
 *  - logs a heartbeat line every 5 minutes.
 * Everything it needs to carry on after a restart is in PostgreSQL: the job row, and one plan_runs
 * row per job and hour, which is also what keeps a double wake-up from planning twice.
 */

export const TICK_MS = 30_000;
export const HEARTBEAT_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;

/**
 * @typedef {{ info: (msg: string, fields?: Record<string, any>) => void, warn: (msg: string, fields?: Record<string, any>) => void, error: (msg: string, fields?: Record<string, any>) => void }} Log
 */

/**
 * @typedef {Object} SchedulerDeps What one pass needs. Tests replace the members they care about.
 * @property {import("../shared/db.js").Queryable} db
 * @property {() => Promise<Date>} now The database's clock unless a test says otherwise.
 * @property {(job: import("../shared/db.js").JobRow) => Promise<import("./planner.js").PlanCounts>} planJob
 * @property {(job: import("../shared/db.js").JobRow) => Promise<unknown>} [reportJob] Writes the report of an ended job. Without it no reports are written.
 * @property {(job: Pick<import("../shared/db.js").JobRow, "id"|"repo"|"answers">, taskIds: string[]) => Promise<number[]>} [closeLeftovers] Closes draft pull requests of fixes an ended job never finished.
 * @property {Map<string, string>} [planFailures] The last failure recorded per job, so a plan that fails every minute is one event.
 * @property {Map<string, Promise<TickAction>>} [planning] Plans under way. With it a pass does not wait for a plan: a first scan can take many minutes, and other jobs must still be stopped in time.
 * @property {Log} log
 */

/**
 * What a pass did for one job.
 * @typedef {"stopped_window_end"|"stopped_budget"|"waiting"|"planned"|"planning"|"already_planned"|"plan_failed"|"gone"} TickAction
 */

/**
 * @param {Date} date
 * @returns {Date} The start of its hour (UTC).
 */
export function hourStart(date) {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

/**
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {string} reason
 * @param {Record<string, any>} detail
 * @returns {Promise<boolean>} False when someone else had stopped the job already.
 */
async function stopWithReason({ db, log }, job, reason, detail) {
  if (!(await stopJob(db, job.id, reason))) return false;
  await recordEvent(db, { jobId: job.id, worker: "control", kind: "job_stopped", detail: { reason, ...detail } });
  log.info("job_stopped", { jobId: job.id, reason, ...detail });
  return true;
}

/**
 * Tells the person who started the shift why nothing is planned, for example a key that was refused.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {unknown} error
 */
async function recordPlanFailure({ db, planFailures }, job, error) {
  if (!planFailures) return;
  const text = messageOf(error);
  if (planFailures.get(job.id) === text) return;
  planFailures.set(job.id, text);
  await recordEvent(db, { jobId: job.id, worker: "control", kind: "plan_failed", detail: { error: text } });
}

/**
 * Runs the Planner for the hour, if nobody did yet. A failed run gives the hour back, so the next
 * pass tries again.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {Date} hour
 * @returns {Promise<TickAction>}
 */
async function planOncePerHour(deps, job, hour) {
  const { db, log, planJob } = deps;
  if (!(await claimPlanRun(db, { jobId: job.id, hourStart: hour }))) return "already_planned";
  try {
    const counts = await planJob(job);
    log.info("planned", { jobId: job.id, hour: hour.toISOString(), ...counts });
    deps.planFailures?.delete(job.id);
    return "planned";
  } catch (error) {
    await releasePlanRun(db, { jobId: job.id, hourStart: hour });
    log.error("plan failed; will try again", { jobId: job.id, hour: hour.toISOString(), err: error });
    await recordPlanFailure(deps, job, error);
    return "plan_failed";
  }
}

/**
 * One pass for one running job.
 * @param {SchedulerDeps} deps
 * @param {import("../shared/db.js").JobRow} job
 * @param {Date} now
 * @returns {Promise<TickAction>}
 */
export async function tickJob(deps, job, now) {
  if (job.window_end.getTime() <= now.getTime()) {
    const stopped = await stopWithReason(deps, job, "window_end", { windowEnd: job.window_end.toISOString() });
    return stopped ? "stopped_window_end" : "gone";
  }
  const spent = await jobSpend(deps.db, job.id);
  if (spent >= Number(job.budget_usd)) {
    const stopped = await stopWithReason(deps, job, "budget", { budgetUsd: job.budget_usd, spentUsd: spent });
    return stopped ? "stopped_budget" : "gone";
  }
  if (job.window_start.getTime() > now.getTime()) return "waiting";
  const { planning } = deps;
  if (!planning) return planOncePerHour(deps, job, hourStart(now));
  if (!planning.has(job.id)) {
    const run = planOncePerHour(deps, job, hourStart(now)).finally(() => planning.delete(job.id));
    // A database failure in there ends only this plan; the next pass tries again.
    planning.set(job.id, run.catch((error) => {
      deps.log.error("plan failed; will try again", { jobId: job.id, err: error });
      return "plan_failed";
    }));
  }
  return "planning";
}

/**
 * Writes the report of every ended job that has none, once per job: the claim in report_runs is the
 * key, so a second control process or a restart never writes it twice. A failed report gives the
 * claim back, so the next pass tries again.
 * @param {SchedulerDeps} deps
 * @returns {Promise<number>} How many reports were written.
 */
export async function reportEndedJobs(deps) {
  const { db, log, reportJob } = deps;
  if (!reportJob) return 0;
  let written = 0;
  for (const job of await listJobsNeedingReport(db)) {
    if (!(await claimReportRun(db, job.id))) continue;
    try {
      await reportJob(job);
      written += 1;
      await recordEvent(db, { jobId: job.id, worker: "control", kind: "report_written", detail: { status: job.status } });
    } catch (error) {
      await releaseReportRun(db, job.id);
      log.error("report failed; will try again", { jobId: job.id, err: error });
    }
  }
  return written;
}

const MAX_CLEANUP_TRIES = 5;
/** @type {Map<string, number>} Failed clean-ups per job, so a revoked key is not tried for ever. */
const cleanupTries = new Map();

/**
 * Closes the draft pull requests of fixes that an ended shift never finished checking: nobody will.
 * @param {SchedulerDeps} deps
 * @returns {Promise<void>}
 */
export async function closeEndedJobsDrafts({ db, log, closeLeftovers }) {
  if (!closeLeftovers) return;
  for (const { job, taskIds } of await listLeftovers(db)) {
    const jobId = String(job.id);
    const tries = cleanupTries.get(jobId) ?? 0;
    if (tries >= MAX_CLEANUP_TRIES) continue;
    try {
      const closed = await closeLeftovers(job, taskIds);
      await recordEvent(db, { jobId, worker: "control", kind: "leftovers_closed", detail: { closed } });
    } catch (error) {
      cleanupTries.set(jobId, tries + 1);
      log.error("closing unfinished pull requests failed", { jobId, try: tries + 1, err: error });
    }
  }
}

/**
 * One pass over every running job, then the reports of ended jobs. A failure for one job is logged
 * and does not stop the others.
 * @param {SchedulerDeps} deps
 * @returns {Promise<Array<{ jobId: string, action: TickAction|"error" }>>}
 */
export async function runTick(deps) {
  const now = await deps.now();
  const results = [];
  for (const job of await listRunningJobs(deps.db)) {
    try {
      results.push({ jobId: job.id, action: await tickJob(deps, job, now) });
    } catch (error) {
      deps.log.error("tick failed for job", { jobId: job.id, err: error });
      results.push({ jobId: job.id, action: /** @type {"error"} */ ("error") });
    }
  }
  try {
    await closeEndedJobsDrafts(deps);
    await reportEndedJobs(deps);
  } catch (error) {
    deps.log.error("reporting failed", { err: error });
  }
  return results;
}

/**
 * @typedef {Object} LoopOptions
 * @property {AbortSignal} stopSignal
 * @property {number} [tickMs]
 * @property {number} [heartbeatMs]
 * @property {() => number} [clock] Milliseconds, for the heartbeat timer only.
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/**
 * Runs passes until the signal aborts, and logs a heartbeat line every `heartbeatMs`.
 * @param {SchedulerDeps} deps
 * @param {LoopOptions} options
 * @returns {Promise<string>} Why the loop ended.
 */
export async function runSchedulerLoop(deps, { stopSignal, tickMs = TICK_MS, heartbeatMs = HEARTBEAT_MS, clock = Date.now, sleep }) {
  const wait = sleep ?? ((/** @type {number} */ ms) => sleepUnlessAborted(ms, stopSignal));
  let lastBeat = -Infinity;
  while (!stopSignal.aborted) {
    const results = await runTick(deps);
    if (clock() - lastBeat >= heartbeatMs) {
      lastBeat = clock();
      deps.log.info("heartbeat", { runningJobs: results.length, actions: results.map((r) => `${r.jobId}:${r.action}`) });
    }
    await wait(tickMs);
  }
  return "sigterm";
}

/**
 * @typedef {Object} MainOptions
 * @property {Pick<NodeJS.WritableStream, "write">} [stdout] Receives the JSON log lines.
 * @property {Pick<NodeJS.WritableStream, "write">} [stderr]
 * @property {typeof fetch} [fetch] Replaces the real network, for tests.
 * @property {AbortSignal} [stopSignal] Stops the loop, as SIGTERM does.
 * @property {number} [tickMs]
 * @property {number} [heartbeatMs]
 * @property {() => Date} [now]
 * @property {NodeJS.Process} [signals] Where SIGTERM and SIGINT arrive.
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {import("../shared/config.js").Config} config Of one job.
 * @returns {ReturnType<typeof createGithub>}
 */
function githubFor(config) {
  return createGithub({ ...config.github, repo: config.github.targetRepo });
}

/**
 * @param {import("../shared/config.js").Config} processConfig
 * @param {import("pg").Pool} pool
 * @returns {SchedulerDeps["closeLeftovers"]}
 */
function leftoverCloser(processConfig, pool) {
  return async (job, taskIds) => {
    const config = await loadJobConfig(pool, processConfig, job);
    const deps = { github: githubFor(config), repo: config.github.targetRepo };
    const closed = [];
    for (const taskId of taskIds) {
      closed.push(...(await closeTaskPrs({ taskId, comment: "Closing: the shift ended before this fix was fully checked.", deps })));
    }
    return closed;
  };
}

/**
 * @param {import("../shared/config.js").Config} processConfig
 * @param {import("pg").Pool} pool
 * @param {typeof fetch|undefined} fetchImpl
 * @param {(message: string, fields?: Record<string, any>) => void} log
 * @returns {Promise<SchedulerDeps["planJob"]>}
 */
async function plannerFor(processConfig, pool, fetchImpl, log) {
  const sharedRules = await loadRules();
  /**
   * @param {import("../shared/config.js").Config} config Of the job.
   * @param {import("../shared/db.js").JobRow} job
   */
  async function planWith(config, job) {
    const sonar = createSonarClient({ ...config.sonar, fetch: fetchImpl });
    if (config.managedCheckout) {
      const targetRepo = createTargetRepo({ config, log });
      await targetRepo.update();
      const analysis = await createScanner({ config, sonar, log }).ensureBaseAnalysis(targetRepo.install);
      await recordEvent(pool, { jobId: job.id, worker: "control", kind: "scan", detail: { result: analysis } });
    }
    const { counts } = await plan({
      db: pool,
      sonar,
      job,
      rules: rulesForJob(sharedRules, job.answers),
      earlier: await findEarlierWork({ db: pool, github: githubFor(config), repo: job.repo }),
      repoDir: path.resolve(config.targetRepoDir),
      projectKey: config.sonar.targetProjectKey,
      maxIssuesPerTask: config.maxIssuesPerTask,
      workerId: config.workerId
    });
    return counts;
  }
  return async (job) => {
    const config = await loadJobConfig(pool, processConfig, job);
    try {
      return await planWith(config, job);
    } catch (error) {
      // The message reaches the log and the job's events; only here are the job's own keys known.
      throw new Error(redact(messageOf(error), [config.github.token, config.sonar.token]), { cause: error });
    }
  };
}

/**
 * `npm run control`: runs until SIGTERM or SIGINT.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {MainOptions} [options]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(env = process.env, options = {}) {
  const { stdout = process.stdout, stderr = process.stderr, signals = process } = options;

  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "control" });
  } catch (error) {
    stderr.write(`control: ${messageOf(error)}\n`);
    return 1;
  }

  const secrets = [config.sonar.token, config.github.token, config.databaseUrl];
  const logger = createLogger({ component: "control", workerId: config.workerId, stream: /** @type {any} */ (stdout), secrets });
  const pool = createPool(config.databaseUrl);
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  signals.once("SIGTERM", onSignal);
  signals.once("SIGINT", onSignal);
  options.stopSignal?.addEventListener("abort", onSignal, { once: true });
  try {
    const rootDir = path.resolve(config.harnessDir);
    const harness = await defineHarness({ name: "vigilante-control", rootDir, sandbox: sandboxFor(rootDir) }).start();
    try {
      /** @type {NonNullable<SchedulerDeps["planning"]>} */
      const planning = new Map();
      /** @type {SchedulerDeps} */
      const deps = {
        db: pool,
        now: options.now ? async () => /** @type {() => Date} */ (options.now)() : () => databaseNow(pool),
        planJob: await plannerFor(config, pool, options.fetch, (message, fields) => logger.info(message, fields)),
        closeLeftovers: leftoverCloser(config, pool),
        planning,
        planFailures: new Map(),
        reportJob: (/** @type {import("../shared/db.js").JobRow} */ job) =>
          runReporterAgent(harness, {
            db: pool,
            jobId: job.id,
            runsDir: path.resolve(config.runsDir),
            summarize: createTirionSummarizer({ models: config.tirionModels, env }),
            secrets
          }),
        log: logger
      };
      logger.info("control_start", { windowTz: config.jobWindowTz });
      const result = await defineSchedulerAgent(harness, {
        run: (signal) => runSchedulerLoop(deps, { stopSignal: signal, tickMs: options.tickMs, heartbeatMs: options.heartbeatMs }),
        stopSignal: stop.signal
      }).start();
      await Promise.all(planning.values());
      if (result.error || result.record.status !== "stopped") {
        logger.error("control_stop", { status: result.record.status, err: result.error });
        return 1;
      }
      logger.info("control_stop", { reason: result.value });
      return 0;
    } finally {
      await harness.stop();
    }
  } catch (error) {
    stderr.write(`control: ${redact(messageOf(error), secrets)}\n`);
    return 1;
  } finally {
    signals.removeListener("SIGTERM", onSignal);
    signals.removeListener("SIGINT", onSignal);
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
