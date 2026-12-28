// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { waitFor } from "../src/shared/time.js";
import { createFakeSonarServer, listen } from "./support/fakeSonarServer.js";
import { countWork, createFakeWorld, FAKE_PROJECT_KEY, workerEnv } from "./support/fakeWorld.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

/**
 * The server loses power in the middle of a night: both of its processes are killed with everything
 * they started, then started again as systemd does at boot. Real processes, PostgreSQL and git;
 * only GitHub, SonarQube and Tirion are fakes.
 */

const CONTROL = fileURLToPath(new URL("../src/control/scheduler.js", import.meta.url));
const SUPERVISOR = fileURLToPath(new URL("../src/worker/supervisor.js", import.meta.url));

/** @returns {string|undefined} */
function findDatabaseUrl() {
  try {
    return loadDatabaseUrl();
  } catch {
    return undefined;
  }
}

const databaseUrl = findDatabaseUrl();
const skip = databaseUrl ? false : "DATABASE_URL is not set: these tests need a real PostgreSQL";

describe("a night that is cut off", { skip, timeout: 120_000 }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let dir;
  /** @type {import("node:http").Server|undefined} */
  let sonar;
  /** @type {Set<import("node:child_process").ChildProcess>} */
  const children = new Set();
  let output = "";

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "cut_off");
    dir = await mkdtemp(path.join(tmpdir(), "cut-off-"));
  });

  after(async () => {
    await Promise.all([...children].map(cutOff));
    await new Promise((resolve) => (sonar ? sonar.close(resolve) : resolve(null)));
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  });

  /** Each process leads its own group, as a systemd unit has its own control group. @param {string} script @param {NodeJS.ProcessEnv} env */
  function start(script, env) {
    const child = spawn(process.execPath, [script], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    return child;
  }

  /** SIGKILL to the whole group: nothing gets a chance to tidy up. @param {import("node:child_process").ChildProcess} child */
  async function cutOff(child) {
    children.delete(child);
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    process.kill(-(/** @type {number} */ (child.pid)), "SIGKILL");
    await gone;
  }

  /** @param {() => Promise<boolean>} check @param {string} what */
  async function until(check, what) {
    try {
      await waitFor(check, { timeoutMs: 45_000, intervalMs: 50, what });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}\n${output.slice(-6000)}`);
    }
  }

  it("finishes every fix exactly once after a restart, and starts nothing new after its end time", async () => {
    // Pushing takes two seconds here, so the cut always falls in the middle of the first fix.
    const world = await createFakeWorld({ pool: db.pool, dir, taskCount: 2, planned: false, pushDelaySeconds: 2 });
    await db.pool.query("UPDATE jobs SET answers = $2::jsonb WHERE id = $1", [world.jobId, JSON.stringify({ branch: "main", allowedRules: ["S3504"] })]);
    sonar = createFakeSonarServer({
      originDir: world.originDir,
      firstNight: true,
      issues: world.files.map((file, index) => ({
        key: `main-${index}`, rule: "javascript:S3504", component: `${FAKE_PROJECT_KEY}:${file}`, project: FAKE_PROJECT_KEY, line: 1,
        message: "Unexpected var, use let or const instead.", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }]
      }))
    });
    const sonarPort = await listen(sonar);
    const { JOB_ID: _job, ...workersEnv } = workerEnv(world, "vps", { sonarPort, base: { ...process.env, DATABASE_URL: db.url } });
    const controlEnv = { ...workersEnv, WORKER_ID: "control", OMEGA_HARNESS_DIR: path.join(dir, "omega-control"), RUNS_DIR: path.join(dir, "runs") };
    const tasks = async () => (await db.pool.query("SELECT file, status, step, claims, attempts FROM tasks WHERE job_id = $1 ORDER BY file", [world.jobId])).rows;

    let control = start(CONTROL, controlEnv);
    let workers = start(SUPERVISOR, workersEnv);
    await until(async () => (await tasks()).some((task) => task.step === "pushed"), "the first fix being pushed");
    await Promise.all([cutOff(control), cutOff(workers)]);
    assert.deepEqual((await tasks()).map((task) => task.status), ["running", "queued"], "the night was cut off in the middle of a fix");

    control = start(CONTROL, controlEnv);
    workers = start(SUPERVISOR, workersEnv);
    await until(async () => (await tasks()).every((task) => task.status === "done"), "both fixes done");
    assert.deepEqual((await tasks()).map(({ file, claims, attempts }) => [file, claims, attempts]), [["lib/f1.js", 2, 0], ["lib/f2.js", 1, 0]]);
    assert.deepEqual(await countWork(world), { tirionRuns: 2, prsCreated: 2 }, "no fix is paid for or proposed twice");

    // Control is gone for good, the end time passes, and there is still work: the worker must see to the limit itself.
    await cutOff(control);
    await cutOff(workers);
    await db.pool.query("UPDATE jobs SET window_end = now() WHERE id = $1", [world.jobId]);
    await db.pool.query("INSERT INTO tasks (job_id, file) VALUES ($1, 'lib/late.js')", [world.jobId]);
    start(SUPERVISOR, workersEnv);
    const job = async () => (await db.pool.query("SELECT status, stop_reason FROM jobs WHERE id = $1", [world.jobId])).rows[0];
    await until(async () => (await job()).status === "stopped", "the shift stopping at its end time");
    assert.equal((await job()).stop_reason, "window_end");
    assert.deepEqual((await tasks()).at(-1), { file: "lib/late.js", status: "queued", step: null, claims: 0, attempts: 0 });
  });
});
