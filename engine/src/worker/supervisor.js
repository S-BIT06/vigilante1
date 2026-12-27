// @ts-check
import { spawn } from "node:child_process";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../shared/config.js";
import { repoSlug } from "../shared/connections.js";
import { createPool, listRunningJobs, upsertWorker } from "../shared/db.js";
import { createLogger } from "../shared/logger.js";
import { sleepUnlessAborted } from "../shared/time.js";
import { checkTirionStatus } from "./tirion.js";

/**
 * `npm run workers`: keeps one worker process running for every running job, so a shift started in
 * the app begins without anyone touching the server. A worker that crashes is started again, more
 * slowly each time it keeps failing. Its id names the repository, not the job, so the same clone and
 * installed packages are used night after night; two shifts on one repository take turns.
 */

export const POLL_MS = 10_000;
const TIRION_CHECK_MS = 10 * 60_000;
const RESTART_MIN_MS = 5000;
const RESTART_MAX_MS = 5 * 60_000;
/** A worker that ran this long was healthy, so its next crash starts the count again. */
const HEALTHY_MS = 10 * 60_000;
const WORKER = fileURLToPath(new URL("./main.js", import.meta.url));

/**
 * @typedef {Object} WorkerProcess
 * @property {Promise<number|null>} exited Resolves with the exit code.
 * @property {() => void} stop Asks the worker to finish its current step.
 */

/**
 * @typedef {Object} Slot One repository's worker.
 * @property {WorkerProcess|null} running
 * @property {string} jobId
 * @property {number} startedAt
 * @property {number} failures Crashes in a row.
 * @property {number} notBefore When it may start again.
 */

/**
 * @typedef {Object} SupervisorDeps
 * @property {string} workerId
 * @property {() => Promise<Array<{ id: string, repo: string }>>} listJobs Running jobs, oldest first.
 * @property {(args: { jobId: string, workerId: string }) => WorkerProcess} startWorker
 * @property {() => number} now
 * @property {(message: string, fields?: Record<string, any>) => void} log
 */

/**
 * @param {SupervisorDeps} deps
 */
export function createSupervisor({ workerId, listJobs, startWorker, now, log }) {
  /** @type {Map<string, Slot>} */
  const slots = new Map();

  /**
   * @param {Slot} slot
   * @param {string} repo
   * @param {number|null} code
   */
  function onExit(slot, repo, code) {
    slot.running = null;
    if (now() - slot.startedAt >= HEALTHY_MS) slot.failures = 0;
    // A clean exit means the job ended, or that its budget is spent.
    const delay = code === 0 ? RESTART_MIN_MS : Math.min(RESTART_MIN_MS * 2 ** slot.failures, RESTART_MAX_MS);
    slot.failures = code === 0 ? 0 : slot.failures + 1;
    slot.notBefore = now() + delay;
    log("worker process ended", { repo, jobId: slot.jobId, code, failures: slot.failures });
  }

  /**
   * @param {{ id: string, repo: string }} job
   */
  function start(job) {
    const slug = repoSlug(job.repo);
    const known = slots.get(slug);
    if (known?.running) return;
    // A new job does not wait for the crashes of the one before it.
    const sameJob = known?.jobId === job.id;
    if (sameJob && now() < known.notBefore) return;
    const running = startWorker({ jobId: job.id, workerId: `${workerId}-${slug}` });
    /** @type {Slot} */
    const slot = { running, jobId: job.id, startedAt: now(), failures: sameJob ? known.failures : 0, notBefore: 0 };
    slots.set(slug, slot);
    log("worker process started", { repo: job.repo, jobId: job.id });
    running.exited.then((code) => onExit(slot, job.repo, code));
  }

  return {
    /** Starts the workers that are missing. A worker whose job ended leaves by itself. */
    async tick() {
      for (const job of await listJobs()) start(job);
    },
    /** Asks every worker to finish its step, and waits for them. */
    async stop() {
      const running = [...slots.values()].flatMap((slot) => slot.running ?? []);
      for (const worker of running) worker.stop();
      await Promise.all(running.map((worker) => worker.exited));
    }
  };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {SupervisorDeps["startWorker"]}
 */
function workerStarter(env) {
  return ({ jobId, workerId }) => {
    /** @type {NodeJS.ProcessEnv} */
    const childEnv = { ...env, JOB_ID: jobId, WORKER_ID: workerId };
    // Omega's folder is locked by the process that uses it, so each worker takes the one named after it.
    delete childEnv.OMEGA_HARNESS_DIR;
    const child = spawn(process.execPath, [WORKER], { env: childEnv, stdio: "inherit" });
    return {
      exited: new Promise((resolve) => {
        child.once("exit", (code) => resolve(code));
        child.once("error", () => resolve(null));
      }),
      stop: () => child.kill("SIGTERM")
    };
  };
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<number>} The process exit code.
 */
export async function main(env = process.env) {
  /** @type {import("../shared/config.js").Config} */
  let config;
  try {
    config = loadConfig(env, { role: "worker" });
  } catch (error) {
    process.stderr.write(`workers: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const secrets = [config.databaseUrl, config.encryptionKey, config.sonar.token, config.github.token];
  const logger = createLogger({ component: "supervisor", workerId: config.workerId, secrets });
  const pool = createPool(config.databaseUrl);
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  process.once("SIGINT", () => stop.abort());
  const supervisor = createSupervisor({
    workerId: config.workerId,
    listJobs: () => listRunningJobs(pool),
    startWorker: workerStarter(env),
    now: Date.now,
    log: (message, fields) => logger.info(message, fields)
  });
  let status = await checkTirionStatus();
  let checkedAt = Date.now();
  logger.info("supervisor_start", { tirionOk: status.tirionOk, vortexOk: status.vortexOk });
  while (!stop.signal.aborted) {
    try {
      if (Date.now() - checkedAt >= TIRION_CHECK_MS) {
        status = await checkTirionStatus();
        checkedAt = Date.now();
      }
      // The app reads this row to know that the server is up and can fix code.
      await upsertWorker(pool, { id: config.workerId, host: os.hostname(), tirionOk: status.tirionOk, vortexOk: status.vortexOk });
      await supervisor.tick();
    } catch (error) {
      logger.error("supervisor pass failed; will try again", { err: error });
    }
    await sleepUnlessAborted(POLL_MS, stop.signal);
  }
  await supervisor.stop();
  await pool.end();
  logger.info("supervisor_stop", {});
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
