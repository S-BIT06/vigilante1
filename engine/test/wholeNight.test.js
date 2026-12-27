// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseUrl } from "../src/shared/config.js";
import { stopJob } from "../src/shared/db.js";
import { waitFor } from "../src/shared/time.js";
import { createFakeSonarServer, listen } from "./support/fakeSonarServer.js";
import { createFakeWorld, FAKE_PROJECT_KEY, FAKE_TOKENS, fakeLogs, readJsonLines, workerEnv } from "./support/fakeWorld.js";
import { createIsolatedDatabase } from "./support/isolatedDb.js";

/**
 * One night on a repository that was just connected in the app, with the two processes the server
 * runs (`npm run control` and `npm run workers`), real git and the real rule check. Only GitHub,
 * SonarQube and Tirion are fakes.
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

/** @param {string} file @param {number} index */
function sonarIssue(file, index) {
  return {
    key: `main-${index}`, rule: "javascript:S3504", component: `${FAKE_PROJECT_KEY}:${file}`, project: FAKE_PROJECT_KEY, line: 1,
    message: "Unexpected var, use let or const instead.", impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }]
  };
}

describe("a whole night on a connected repository", { skip, timeout: 80_000 }, () => {
  /** @type {Awaited<ReturnType<typeof createIsolatedDatabase>>} */
  let db;
  /** @type {string} */
  let dir;
  /** @type {import("node:http").Server} */
  let sonar;
  /** @type {Array<import("node:child_process").ChildProcess>} */
  const children = [];
  let output = "";

  before(async () => {
    db = await createIsolatedDatabase(/** @type {string} */ (databaseUrl), "whole_night");
    dir = await mkdtemp(path.join(tmpdir(), "whole-night-"));
  });

  after(async () => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await new Promise((resolve) => (sonar ? sonar.close(resolve) : resolve(null)));
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  });

  /** @param {string} script @param {Record<string, string>} env */
  function start(script, env) {
    const child = spawn(process.execPath, [script], { env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    return new Promise((resolve) => child.once("exit", resolve));
  }

  it("scans, plans, fixes and opens one checked draft per file, up to the limit, and cleans up at the end", async () => {
    const world = await createFakeWorld({ pool: db.pool, dir, taskCount: 3, planned: false });
    await db.pool.query("UPDATE jobs SET answers = $2::jsonb WHERE id = $1", [world.jobId, JSON.stringify({ branch: "main", allowedRules: ["S3504"], maxOpenPrs: 2 })]);
    sonar = createFakeSonarServer({ originDir: world.originDir, firstNight: true, issues: world.files.map(sonarIssue) });
    const sonarPort = await listen(sonar);
    const base = { ...process.env, DATABASE_URL: db.url };
    const { JOB_ID: _job, ...env } = workerEnv(world, "vps", { sonarPort, base });

    const control = start(CONTROL, { ...env, WORKER_ID: "control", OMEGA_HARNESS_DIR: path.join(dir, "omega-control"), RUNS_DIR: path.join(dir, "runs") });
    const workers = start(SUPERVISOR, env);
    const tasks = async () => (await db.pool.query("SELECT file, status, step, tested, pr_url, attempts FROM tasks WHERE job_id = $1 ORDER BY file", [world.jobId])).rows;
    const kinds = async () => (await db.pool.query("SELECT kind, detail FROM events WHERE job_id = $1 ORDER BY id", [world.jobId])).rows;
    try {
      await waitFor(async () => (await kinds()).some((event) => event.kind === "pr_limit"), { timeoutMs: 45_000, intervalMs: 200, what: "the limit of two pull requests" });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}\n${output.slice(-6000)}`);
    }

    const rows = await tasks();
    assert.deepEqual(rows.map((task) => [task.file, task.status, task.tested, task.attempts]), [
      ["lib/f1.js", "done", true, 0],
      ["lib/f2.js", "done", true, 0],
      ["lib/f3.js", "queued", null, 0]
    ]);
    const events = await kinds();
    assert.deepEqual(events.find((event) => event.kind === "scan")?.detail, { result: "scanned" }, "the first night scans the main branch");
    assert.equal(events.find((event) => event.kind === "plan")?.detail.tasks, 3);

    const calls = await readJsonLines(fakeLogs(world).ghState);
    const created = calls.filter((call) => call.op === "create");
    assert.equal(created.length, 2);
    const edits = calls.filter((call) => call.op === "edit");
    for (const edit of edits) {
      assert.match(edit.body, /- Issues: 1 of 1 confirmed gone .* ✅/);
      assert.match(edit.body, /- Tests of this file: `node --test test\/f\d\.test\.js` passed ✅/);
      assert.deepEqual(edit.addLabels, []);
    }

    const git = (/** @type {string[]} */ ...args) => execFileSync("git", ["--git-dir", world.originDir, ...args], { encoding: "utf8" }).trim();
    assert.equal(git("show", "main:lib/f1.js").split("\n")[0], "var value = 1;", "main is never touched");
    for (const [index, { head }] of created.entries()) {
      assert.equal(git("show", `${head}:lib/f${index + 1}.js`).split("\n")[0], `let value = ${index + 1};`);
      assert.equal(git("diff", "--name-only", `main...${head}`), `lib/f${index + 1}.js`, "one file per pull request");
    }
    const scans = (await readFile(path.join(dir, "checkouts", "bot__fake-world", "vps-bot__fake-world", "fake-scanner.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(scans.map((scan) => scan.token), [FAKE_TOKENS.sonar, FAKE_TOKENS.sonar]);

    await stopJob(db.pool, world.jobId, "manual");
    for (const child of children) child.kill("SIGTERM");
    assert.deepEqual(await Promise.all([control, workers]), [0, 0], output.slice(-3000));
    for (const secret of Object.values(FAKE_TOKENS)) assert.ok(!output.includes(secret), "no key is ever logged");
    const { rows: workerRows } = await db.pool.query("SELECT id, tirion_ok FROM workers ORDER BY id");
    assert.deepEqual(workerRows, [{ id: "vps", tirion_ok: true }, { id: "vps-bot__fake-world", tirion_ok: true }]);
  });
});
