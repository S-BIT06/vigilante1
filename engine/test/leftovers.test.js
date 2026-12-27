// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { findEarlierWork } from "../src/control/earlierWork.js";
import { closeEndedJobsDrafts, runTick } from "../src/control/scheduler.js";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { claimTask, createJob, startJob, stopJob } from "../src/shared/db.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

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

describe("what a shift leaves behind", { skip }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {any[]} */
  let logs = [];
  const log = { info: () => {}, warn: () => {}, error: (/** @type {string} */ msg, /** @type {any} */ fields) => logs.push([msg, fields]) };

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "leftovers_test");
  });
  after(() => db.drop());

  /** @param {string} [repo] */
  async function newJob(repo = "me/app") {
    const job = await createJob(db.pool, { repo, windowStart: new Date(Date.now() - 60_000), windowEnd: new Date(Date.now() + 3_600_000), budgetUsd: 5, answers: { branch: "main" } });
    await startJob(db.pool, job.id);
    return job.id;
  }

  /**
   * @param {string} jobId
   * @param {{ file: string, status?: string, branch?: string|null, prUrl?: string|null, aliveSec?: number|null, issue?: string }} task
   * @returns {Promise<string>}
   */
  async function addTask(jobId, { file, status = "queued", branch = null, prUrl = null, aliveSec = null, issue }) {
    const { rows } = await db.pool.query(
      `INSERT INTO tasks (job_id, file, status, branch, pr_url, alive_until)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision)) RETURNING id`,
      [jobId, file, status, branch, prUrl, aliveSec]
    );
    if (issue) {
      await db.pool.query(
        `INSERT INTO task_issues (task_id, job_id, issue_key, rule, rule_name, message, file, line) VALUES ($1, $2, $3, 'S3504', 'n', 'm', $4, 1)`,
        [rows[0].id, jobId, issue, file]
      );
    }
    return String(rows[0].id);
  }

  it("claims only fixes that already have a branch while the review queue is full", async () => {
    const jobId = await newJob();
    await addTask(jobId, { file: "new.js" });
    const started = await addTask(jobId, { file: "started.js", branch: "fix/task-2-t1", status: "running", aliveSec: -5 });
    const claim = (/** @type {boolean} */ startedOnly) => claimTask(db.pool, { jobId, workerId: "w", leaseSeconds: 45, startedOnly });
    assert.equal((await claim(true))?.id, started);
    assert.equal(await claim(true), null);
    assert.equal((await claim(false))?.file, "new.js");
    await stopJob(db.pool, jobId, "manual");
    await db.pool.query("DELETE FROM tasks WHERE job_id = $1", [jobId]);
  });

  it("records why a plan fails once, not on every pass", async () => {
    const jobId = await newJob("me/broken");
    let message = "SonarQube refused the key";
    const deps = {
      db: db.pool,
      log,
      now: async () => new Date(),
      planFailures: new Map(),
      planJob: async () => {
        throw new Error(message);
      }
    };
    await runTick(deps);
    await runTick(deps);
    message = "GitHub refused the key";
    await runTick(deps);
    const { rows } = await db.pool.query("SELECT detail FROM events WHERE job_id = $1 AND kind = 'plan_failed' ORDER BY id", [jobId]);
    assert.deepEqual(rows.map((row) => row.detail.error), ["SonarQube refused the key", "GitHub refused the key"]);
    await stopJob(db.pool, jobId, "manual");
  });

  it("closes the drafts of unfinished fixes once, after the last worker let go", async () => {
    const jobId = await newJob();
    const unfinished = await addTask(jobId, { file: "a.js", branch: "b", status: "running", aliveSec: 30 });
    await addTask(jobId, { file: "b.js" });
    await addTask(jobId, { file: "c.js", branch: "c", status: "done", prUrl: "https://x/1" });
    /** @type {any[]} */
    const calls = [];
    const deps = /** @type {any} */ ({
      db: db.pool, log,
      closeLeftovers: async (/** @type {any} */ job, /** @type {string[]} */ taskIds) => {
        calls.push([job.repo, job.answers, taskIds]);
        return [12];
      }
    });
    await closeEndedJobsDrafts(deps);
    assert.deepEqual(calls, [], "the shift is still running");
    await stopJob(db.pool, jobId, "window_end");
    await closeEndedJobsDrafts(deps);
    assert.deepEqual(calls, [], "a worker still holds the task");
    await db.pool.query("UPDATE tasks SET alive_until = now() - interval '1 second' WHERE id = $1", [unfinished]);
    await closeEndedJobsDrafts(deps);
    await closeEndedJobsDrafts(deps);
    assert.deepEqual(calls, [["me/app", { branch: "main" }, [unfinished]]]);
    const { rows } = await db.pool.query("SELECT detail FROM events WHERE job_id = $1 AND kind = 'leftovers_closed'", [jobId]);
    assert.deepEqual(rows, [{ detail: { closed: [12] } }]);
  });

  it("gives up on closing after five tries", async () => {
    const jobId = await newJob("me/revoked");
    await addTask(jobId, { file: "a.js", branch: "b" });
    await stopJob(db.pool, jobId, "manual");
    let tries = 0;
    logs = [];
    const deps = /** @type {any} */ ({
      db: db.pool, log,
      closeLeftovers: async () => {
        tries += 1;
        throw new Error("Bad credentials");
      }
    });
    for (let i = 0; i < 8; i += 1) await closeEndedJobsDrafts(deps);
    assert.equal(tries, 5);
    assert.equal(logs.length, 5);
  });

  it("leaves files with an open pull request and issues of a rejected one out of the next plan", async () => {
    const jobId = await newJob("me/earlier");
    await addTask(jobId, { file: "open.js", status: "done", prUrl: "https://x/1", issue: "i1" });
    await addTask(jobId, { file: "closed.js", status: "done", prUrl: "https://x/2", issue: "i2" });
    await addTask(jobId, { file: "merged.js", status: "done", prUrl: "https://x/3", issue: "i3" });
    await addTask(jobId, { file: "none.js" });
    const states = [["https://x/1", "OPEN"], ["https://x/2", "CLOSED"], ["https://x/3", "MERGED"]];
    const github = { listOurPrs: async () => /** @type {any} */ (states.map(([url, state]) => ({ url, state }))) };
    const earlier = await findEarlierWork({ db: db.pool, github, repo: "me/earlier" });
    assert.deepEqual([[...earlier.openPrFiles], [...earlier.rejectedIssues]], [["open.js"], ["i2"]]);

    const unknown = await findEarlierWork({ db: db.pool, github: { listOurPrs: async () => assert.fail("GitHub is not asked without earlier fixes") }, repo: "me/first-night" });
    assert.equal(unknown.openPrFiles.size, 0);
    await stopJob(db.pool, jobId, "manual");
  });

  it("does not keep other shifts waiting while one is being planned", async () => {
    const slow = await newJob("me/slow");
    /** @type {(counts: any) => void} */
    let finish = () => {};
    const planning = new Map();
    const deps = /** @type {any} */ ({ db: db.pool, log, now: async () => new Date(), planning, planJob: () => new Promise((resolve) => (finish = resolve)) });
    assert.deepEqual((await runTick(deps)).map((r) => [r.jobId, r.action]), [[slow, "planning"]]);
    await runTick(deps);
    assert.equal(planning.size, 1, "the same plan is not started twice");
    const run = planning.get(slow);
    await new Promise((resolve) => setTimeout(resolve, 50));
    finish({});
    assert.equal(await run, "planned");
    assert.equal(planning.size, 0);
  });
});
