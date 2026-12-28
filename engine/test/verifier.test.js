// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runGit } from "../src/worker/git.js";
import { RetryLater } from "../src/shared/retryLater.js";
import { SonarError } from "../src/shared/sonar.js";
import { COMMAND_TIMEOUT_MS, createVerifierDeps, describeGate, verify } from "../src/worker/verifier.js";
import { commitAll, withFiles, writeFiles } from "./support/tempRepo.js";

const FILE = "lib/map.js";
const COMMIT = "a".repeat(40);
const DIR = "/repo/.worktrees/task-7-t42";
const TASK = { id: "7", ticket: "42", file: FILE };
const ISSUES = [
  { issue_key: "k1", rule: "S3504", message: "Replace this var.", line: 10 },
  { issue_key: "k2", rule: "javascript:S3504", message: "Replace this var.", line: 40 },
  { issue_key: "k3", rule: "S3504", message: "deferred", line: 90, deferred: true }
];
const PULL_REQUEST = { number: 12, branch: "fix/task-7-t42", base: "main" };
/** @type {import("../src/worker/repoChecks.js").FileChecks} */
const CHECKS = { build: "npm run build", tests: "npx mocha test/map.js", suite: null, tested: true, notes: [], blocked: null };
const PASSED = { exitCode: 0, timedOut: false, output: "" };

/**
 * A verification where everything passes. Override any dependency.
 * @param {Partial<import("../src/worker/verifier.js").VerifierDeps>} [overrides]
 */
function setup(overrides = {}) {
  /** @type {Array<[string, any]>} What was called, in order. */
  const calls = [];
  /** @param {string} name @param {any} answer */
  const record = (name, answer) => async (/** @type {any} */ args) => {
    calls.push([name, args]);
    return answer;
  };
  /** @type {import("../src/worker/verifier.js").VerifierDeps} */
  const deps = {
    projectKey: "proj",
    env: { PATH: "/usr/bin", HOME: "/home/w", SONAR_TOKEN: "s", GITHUB_TOKEN: "g" },
    checksFor: async () => CHECKS,
    runCommand: record("run", PASSED),
    checkRules: record("rules", { S3504: { before: [10, 40, 90], after: [90] } }),
    markIssuesVerified: record("mark", true),
    scanPullRequest: record("scan", undefined),
    sonar: { qualityGateStatus: record("gate", { status: "OK" }), searchIssues: record("issues", []) },
    removeWorktree: record("remove", undefined),
    recordEvent: async (kind, detail) => {
      calls.push([`event ${kind}`, detail]);
    },
    passed: new Set(),
    ...overrides
  };
  const run = () => verify({ task: TASK, issues: ISSUES, commit: COMMIT, worktreeDir: DIR, openDraft: record("draft", PULL_REQUEST), deps });
  const names = () => calls.map(([name]) => name).filter((name) => !name.startsWith("event"));
  /** @param {string} name */
  const callsTo = (name) => calls.filter(([called]) => called === name).map(([, args]) => args);
  return { run, names, callsTo };
}

describe("worker/verifier", () => {
  it("checks on this machine first, then opens the draft, scans it, and marks the issues", async () => {
    const t = setup();
    assert.deepEqual(await t.run(), { result: "pass" });
    assert.deepEqual(t.names(), ["run", "run", "rules", "mark", "draft", "scan", "gate", "issues", "remove"]);
    assert.deepEqual(t.callsTo("run").map((args) => args.command), ["npm run build", "npx mocha test/map.js"]);
    assert.deepEqual(t.callsTo("run")[0], { command: "npm run build", cwd: DIR, env: { PATH: "/usr/bin", HOME: "/home/w", CI: "true" }, timeoutMs: COMMAND_TIMEOUT_MS });
    assert.deepEqual(t.callsTo("rules"), [{ file: FILE, commit: COMMIT, worktreeDir: DIR, rules: ["S3504"] }], "without the deferred issue");
    assert.deepEqual(t.callsTo("mark"), [{ taskId: "7", ticket: "42", issueKeys: ["k1", "k2"] }]);
    assert.deepEqual(t.callsTo("scan"), [{ commit: COMMIT, pullRequest: PULL_REQUEST }]);
    assert.deepEqual(t.callsTo("gate"), [{ projectKey: "proj", pullRequest: 12 }]);
    assert.deepEqual(t.callsTo("issues"), [{ projectKey: "proj", pullRequest: 12 }]);
    assert.deepEqual(t.callsTo("event verify_step").map((detail) => detail.step), ["build", "tests", "issues_gone", "analysis", "gate", "no_new_issues"]);
  });

  it("runs the rest of the suite for a file without tests, and nothing when there is none", async () => {
    const suite = setup({ checksFor: async () => ({ ...CHECKS, tests: null, suite: "npm test", tested: false }) });
    await suite.run();
    assert.deepEqual(suite.callsTo("run").map((args) => args.command), ["npm run build", "npm test"]);
    const none = setup({ checksFor: async () => ({ ...CHECKS, tests: null, tested: false }) });
    assert.deepEqual(await none.run(), { result: "pass" });
    assert.equal(none.callsTo("run").length, 1);
  });

  it("fails on a broken build or test with the first lines, masked, before a pull request exists", async () => {
    const output = ["  1 failing", "", ...Array.from({ length: 30 }, (_, i) => `line ${i} secret-value`)].join("\n");
    for (const [failing, reason] of [["npm run build", "build_failed"], ["npx mocha test/map.js", "tests_failed"]]) {
      const t = setup({ secrets: ["secret-value"], runCommand: async ({ command }) => (command === failing ? { exitCode: 1, timedOut: false, output } : PASSED) });
      const result = await t.run();
      assert.ok(result.result === "fail");
      assert.equal(result.reason, reason);
      assert.equal(result.error.split("\n").length, 15);
      assert.match(result.error, /^ {2}1 failing\nline 0 \[REDACTED\]/);
      assert.deepEqual(t.callsTo("draft"), []);
      assert.deepEqual(t.callsTo("remove"), [DIR]);
    }
  });

  it("fails on a time-out, and names the exit code when the command printed nothing", async () => {
    const slow = setup({ runCommand: async () => ({ exitCode: null, timedOut: true, output: "" }) });
    assert.deepEqual(await slow.run(), { result: "fail", reason: "build_failed", error: "The build timed out after 10 minutes" });
    const silent = setup({ runCommand: async () => ({ exitCode: 2, timedOut: false, output: "" }) });
    assert.deepEqual(await silent.run(), { result: "fail", reason: "build_failed", error: "The build exited with code 2" });
  });

  it("fails when an issue is still there, and marks nothing", async () => {
    const t = setup({ checkRules: async () => ({ S3504: { before: [10, 40], after: [40] } }) });
    const result = await t.run();
    assert.ok(result.result === "fail");
    assert.equal(result.reason, "issue_still_present");
    assert.match(result.error, /Rule S3504 is still reported at line 40/);
    assert.deepEqual([...t.callsTo("mark"), ...t.callsTo("draft")], []);
  });

  it("goes on with issues the local rule never saw, marks none of them, and records which", async () => {
    const t = setup({ checkRules: async () => ({}) });
    assert.deepEqual(await t.run(), { result: "pass" });
    assert.deepEqual(t.callsTo("mark"), []);
    assert.deepEqual(t.callsTo("event issues_unconfirmed"), [{ issueKeys: ["k1", "k2"] }]);
  });

  it("reports a stale ticket as fenced", async () => {
    assert.deepEqual(await setup({ markIssuesVerified: async () => false }).run(), { result: "fail", reason: "fenced", error: "ticket is no longer current" });
  });

  it("fails on the quality gate, and on any issue the pull request adds", async () => {
    const conditions = [{ status: "OK", metricKey: "a" }, { status: "ERROR", metricKey: "new_violations", comparator: "GT", errorThreshold: "0", actualValue: "1" }];
    const gate = setup({ sonar: { qualityGateStatus: async () => ({ status: "ERROR", conditions }), searchIssues: async () => [] } });
    assert.deepEqual(await gate.run(), { result: "fail", reason: "gate_failed", error: "Quality gate condition failed: new_violations is 1 (limit 0, comparator GT)" });

    const added = [{ key: "n", rule: "javascript:S1", component: "proj:lib/map.js", line: 70, message: "New problem." }];
    const issues = setup({ sonar: { qualityGateStatus: async () => ({ status: "OK" }), searchIssues: async () => added } });
    assert.deepEqual(await issues.run(), { result: "fail", reason: "gate_failed", error: "New issue: javascript:S1 at line 70 of lib/map.js: New problem." });
  });

  it("tries again later when SonarQube is slow, down or refuses the scan, and does not build twice", async () => {
    let error = /** @type {Error|null} */ (new RetryLater("analysis_timeout", "slow"));
    const t = setup({
      scanPullRequest: async () => {
        if (error) throw error;
      }
    });
    assert.deepEqual(await t.run(), { result: "retryable", reason: "analysis_timeout" });
    error = new SonarError("down", { status: 500, endpoint: "/x" });
    assert.deepEqual(await t.run(), { result: "retryable", reason: "sonar_unavailable" });
    assert.deepEqual(t.callsTo("remove"), [], "the worktree is kept");
    assert.deepEqual(t.callsTo("event verify_retry").map((detail) => detail.error), ["slow", "down"]);
    error = null;
    assert.deepEqual(await t.run(), { result: "pass" });
    assert.equal(t.callsTo("run").length, 2, "one build and one test run in all");
  });

  it("rethrows any other error and keeps the worktree", async () => {
    const t = setup({
      checksFor: async () => {
        throw new Error("disk gone");
      }
    });
    await assert.rejects(t.run(), /disk gone/);
    assert.deepEqual(t.callsTo("remove"), []);
  });

  it("returns the verdict even when removing the worktree fails, and logs it masked", async () => {
    /** @type {any[]} */
    const logs = [];
    const t = setup({
      secrets: ["tok-123"],
      log: (message, fields) => logs.push({ message, ...fields }),
      removeWorktree: async () => {
        throw new Error("cannot remove tok-123");
      }
    });
    assert.deepEqual(await t.run(), { result: "pass" });
    assert.equal(logs.find((entry) => entry.message === "verifier cleanup failed").error, "cannot remove [REDACTED]");
  });

  it("describeGate names the status when no condition is marked as failing, and caps the lines", () => {
    assert.equal(describeGate({ status: "NONE" }), "Quality gate status is NONE");
    assert.equal(describeGate({}), "Quality gate status is unknown");
    const many = Array.from({ length: 20 }, (_, i) => ({ status: "ERROR", metricKey: `m${i}`, comparator: "GT", errorThreshold: "1", actualValue: "2" }));
    assert.equal(describeGate({ status: "ERROR", conditions: many }).split("\n").length, 15);
  });
});

describe("worker/verifier createVerifierDeps", () => {
  it("compares the file with where the fix branched off, not with what the branch has become", () =>
    withFiles({ "lib/map.js": "var a = 1;\nexport default a;\n" }, async (dir) => {
      const base = await commitAll(dir, "base");
      await writeFiles(dir, { "lib/map.js": "const a = 1;\nexport default a;\n" });
      const fix = await commitAll(dir, "fix");
      await runGit(["checkout", "--quiet", "-b", "later", base], { cwd: dir });
      await writeFiles(dir, { "lib/map.js": "let a = 1;\nexport default a;\n" });
      await runGit(["update-ref", "refs/remotes/origin/develop", await commitAll(dir, "someone else's change")], { cwd: dir });

      const config = /** @type {any} */ ({
        targetRepoDir: dir, workerId: "w1", databaseUrl: "postgres://x", analysisPollMs: 1,
        sonar: { hostUrl: "https://sonar.test", token: "tok", organization: "org", targetProjectKey: "proj" },
        github: { token: "gh", baseBranch: "develop", targetRepo: "me/app" }
      });
      const deps = createVerifierDeps({ config, pool: /** @type {any} */ ({}), task: { id: "7", job_id: "3" }, ticket: "42", checksFor: async () => CHECKS, env: process.env });
      const reports = await deps.checkRules({ file: "lib/map.js", commit: fix, worktreeDir: dir, rules: ["S3504"] });
      assert.deepEqual(reports, { S3504: { before: [1], after: [] } });
      assert.deepEqual(deps.secrets, ["tok", "gh", "postgres://x"]);
      await writeFiles(dir, { "lib/map.js": "const =" });
      const broken = await commitAll(dir, "does not parse");
      assert.deepEqual(await deps.checkRules({ file: "lib/map.js", commit: broken, worktreeDir: dir, rules: ["S3504"] }), {}, "nothing is confirmed when the check cannot run");
    }));
});
