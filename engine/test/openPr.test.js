// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { RetryLater } from "../src/shared/retryLater.js";
import { runGit } from "../src/worker/git.js";
import {
  closeTaskPrs,
  completePr,
  createOpenPrDeps,
  DEFAULT_BODY_TEMPLATE_PATH,
  ensureDraftPr,
  parseNumstat,
  renderPrBody
} from "../src/worker/openPr.js";

const REPO = "bot/async";
const TASK = { id: "7", job_id: "3", ticket: "42", file: "lib/map.js" };
const ISSUES = [
  { issue_key: "AZm6rIh1g-C5Z_YC3ur0", rule: "javascript:S3504", rule_name: "var declarations", line: 10, verified_fixed: true },
  { issue_key: "second key", rule: "javascript:S3504", rule_name: "var declarations", line: 40, verified_fixed: true }
];
/** @type {import("../src/worker/repoChecks.js").FileChecks} */
const TESTED = { build: "npm run build", tests: "npx vitest run lib/map.test.js", suite: null, tested: true, notes: [], blocked: null };
/** @type {import("../src/worker/repoChecks.js").FileChecks} */
const UNTESTED = { build: "npm run build", tests: null, suite: null, tested: false, notes: ["The tests of this file already fail without this change, so they were not used as a check."], blocked: null };
const BRANCH = "fix/task-7-t42";
const COMMIT = "c".repeat(40);

/**
 * @param {number} number
 * @param {string} branch
 * @param {boolean} [isDraft]
 * @returns {import("../src/shared/github.js").PullRequest}
 */
function pr(number, branch, isDraft = false) {
  return { repo: REPO, number, url: `https://github.com/${REPO}/pull/${number}`, isDraft, headRefName: branch, createdAt: "2026-12-20T00:00:00Z" };
}

/**
 * Deps with an in-memory GitHub. `existing` are the open PRs with the task's label.
 * @param {{ existing?: import("../src/shared/github.js").PullRequest[], fenced?: boolean, open?: number }} [options]
 */
function makeDeps({ existing = [], fenced = false, open = 0 } = {}) {
  /** @type {any[]} */
  const created = [];
  /** @type {any[]} */
  const edited = [];
  /** @type {any[]} */
  const closed = [];
  /** @type {any[]} */
  const updates = [];
  /** @type {any[]} */
  const events = [];
  /** @type {import("../src/worker/openPr.js").OpenPrDeps} */
  const deps = {
    repo: REPO,
    sonarHostUrl: "https://sonarcloud.io/",
    projectKey: "bot_async",
    workerId: "worker-a",
    maxOpenPrs: 10,
    github: {
      listPrsByLabel: async () => existing,
      countOpenPrs: async () => open,
      createDraftPr: async (args) => {
        created.push(args);
        return pr(50, args.head, true);
      },
      updatePr: async (args) => {
        edited.push(args);
      },
      closePr: async (args) => {
        closed.push(args);
      }
    },
    diffStat: async () => ({ added: 3, deleted: 2 }),
    fencedUpdate: async (args) => {
      updates.push(args);
      return !fenced;
    },
    recordEvent: async (kind, detail) => {
      events.push({ kind, detail });
    },
    readTemplate: () => readFile(DEFAULT_BODY_TEMPLATE_PATH, "utf8")
  };
  return { deps, created, edited, closed, updates, events };
}

/** @param {ReturnType<typeof makeDeps>} made */
const argsFor = (made) => ({ task: TASK, issues: ISSUES, branch: BRANCH, commit: COMMIT, attempt: 2, deps: made.deps });

describe("worker/openPr ensureDraftPr", () => {
  it("opens one draft with the task label that says the checks are still running", async () => {
    const made = makeDeps();
    const { pr: opened, created, closed } = await ensureDraftPr(argsFor(made));
    assert.deepEqual([opened.number, created, closed], [50, true, []]);
    const [args] = made.created;
    assert.deepEqual([args.repo, args.head, args.label, args.title], [REPO, BRANCH, "vigilante-task-7", "Fix SonarQube issues in lib/map.js"]);
    assert.match(args.body, /Still running\. This pull request is not ready for a review yet/);
    assert.doesNotMatch(args.body, /✅|\{\w+\}/);
    assert.deepEqual(made.updates, [], "the task is not done yet");
  });

  it("finds the PR of its own branch again (a repair, or a restart)", async () => {
    const made = makeDeps({ existing: [pr(31, BRANCH, true)], open: 10 });
    assert.equal((await ensureDraftPr(argsFor(made))).pr.number, 31);
    assert.equal(made.created.length, 0);
  });

  it("replaces a PR on an older ticket's branch: only the task's own branch is ever checked", async () => {
    const made = makeDeps({ existing: [pr(30, "fix/task-7-t10", true)], open: 10 });
    const { pr: opened, closed } = await ensureDraftPr(argsFor(made));
    assert.equal(opened.number, 50);
    assert.deepEqual(closed, [30]);
    assert.match(made.closed[0].comment, /duplicate of #50/);
    assert.deepEqual(made.events, [{ kind: "duplicate_pr", detail: { kept: 50, closed: [30] } }]);
  });

  it("opens no new PR once the limit is reached, and says to try later", async () => {
    const made = makeDeps({ open: 10 });
    await assert.rejects(ensureDraftPr(argsFor(made)), (error) => {
      assert.ok(error instanceof RetryLater);
      assert.equal(error.reason, "pr_limit");
      return true;
    });
    assert.equal(made.created.length, 0);
  });
});

describe("worker/openPr completePr", () => {
  it("writes the results into the draft and records it on the task", async () => {
    const made = makeDeps({ existing: [pr(31, BRANCH, true)] });
    const url = `https://github.com/${REPO}/pull/31`;
    assert.deepEqual(await completePr({ ...argsFor(made), checks: TESTED }), { result: "reused", pr: { number: 31, url }, closed: [] });
    assert.deepEqual(made.updates, [{ taskId: "7", ticket: "42", fields: { pr_url: url, step: "pr_open", status: "done", tested: true } }]);

    const [{ number, body, untested }] = made.edited;
    assert.deepEqual([number, untested], [31, false]);
    assert.match(body, /^## Fixes SonarQube issues in `lib\/map\.js`\n/);
    assert.match(body, /- javascript:S3504 var declarations \(line 10\) — https:\/\/sonarcloud\.io\/project\/issues\?id=bot_async&open=AZm6rIh1g-C5Z_YC3ur0\n/);
    assert.match(body, /open=second%20key/);
    assert.match(body, /\*\*What changed:\*\* lib\/map\.js: \+3 −2 lines/);
    assert.match(body, /- Build: `npm run build` passed ✅/);
    assert.match(body, /- Tests of this file: `npx vitest run lib\/map\.test\.js` passed ✅/);
    assert.match(body, /- Issues: 2 of 2 confirmed gone .* ✅/);
    assert.match(body, /Attempts: 2 · Worker: worker-a · Ticket: #42/);
    assert.doesNotMatch(body, /Untested|\{\w+\}/);
  });

  it("says clearly that no test covered the change, and labels it", async () => {
    const made = makeDeps();
    await completePr({ ...argsFor(made), checks: UNTESTED });
    const [{ body, untested }] = made.edited;
    assert.equal(untested, true);
    assert.match(body, /\*\*Untested change\.\*\* No test covered this file/);
    assert.match(body, /- Tests: none cover this file ⚠️/);
    assert.match(body, /- The tests of this file already fail without this change/);
    assert.equal(made.updates[0].fields.tested, false);
  });

  it("names the rest of the suite when only that ran", async () => {
    const made = makeDeps();
    await completePr({ ...argsFor(made), checks: { ...UNTESTED, suite: "npm test" } });
    assert.match(made.edited[0].body, /none cover this file\. The rest of the test suite passed ⚠️/);
  });

  it("does not claim an issue is gone when the rule could not confirm it", async () => {
    const made = makeDeps();
    await completePr({ ...argsFor(made), issues: [ISSUES[0], { ...ISSUES[1], verified_fixed: false }], checks: TESTED });
    assert.match(made.edited[0].body, /1 of 2 confirmed gone .*The other 1 could not be confirmed here; SonarQube will show them after the merge ⚠️/);
  });

  it("reports a fenced task", async () => {
    assert.deepEqual(await completePr({ ...argsFor(makeDeps({ fenced: true })), checks: TESTED }), { result: "fenced" });
  });
});

describe("worker/openPr closeTaskPrs", () => {
  it("closes every open PR of the task with the reason", async () => {
    const made = makeDeps({ existing: [pr(9, BRANCH, true)] });
    assert.deepEqual(await closeTaskPrs({ taskId: "7", comment: "why", deps: made.deps }), [9]);
    assert.deepEqual(made.closed, [{ repo: REPO, number: 9, comment: "why" }]);
  });
});

describe("worker/openPr helpers", () => {
  it("parseNumstat adds up lines and counts a binary file as 0", () => {
    assert.deepEqual(parseNumstat("3\t2\tlib/map.js\n-\t-\timg.png\n"), { added: 3, deleted: 2 });
    assert.deepEqual(parseNumstat(""), { added: 0, deleted: 0 });
  });

  it("renderPrBody never expands a placeholder inside a value", () => {
    const made = makeDeps();
    const body = renderPrBody({
      template: "{file} / {issues}",
      deps: made.deps,
      task: { ...TASK, file: "{issues}" },
      issues: [],
      attempt: 1,
      stat: { added: 0, deleted: 0 },
      checks: null
    });
    assert.equal(body, "{issues} / ");
  });

  it("renderPrBody links issues quickly even when the host URL ends in a very long run of slashes", () => {
    const made = makeDeps();
    const deps = { ...made.deps, sonarHostUrl: `https://sonarcloud.io${"/".repeat(50_000)}` };
    const started = Date.now();
    const body = renderPrBody({ template: "{issues}", deps, task: TASK, issues: ISSUES.slice(0, 1), attempt: 1, stat: { added: 0, deleted: 0 }, checks: null });
    assert.ok(Date.now() - started < 1000);
    assert.ok(body.includes("https://sonarcloud.io/project/issues?id="));
  });
});

describe("worker/openPr createOpenPrDeps", () => {
  it("reads the real diff against origin/main for one file, and wires the database", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "openpr-"));
    try {
      const identity = ["-c", "user.name=t", "-c", "user.email=t@example.test"];
      await runGit(["init", "-b", "main"], { cwd: dir });
      await mkdir(path.join(dir, "lib"));
      await writeFile(path.join(dir, "lib", "map.js"), "var a = 1;\nvar b = 2;\n");
      await runGit(["add", "."], { cwd: dir });
      await runGit([...identity, "commit", "-m", "base"], { cwd: dir });
      await runGit(["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: dir });
      await writeFile(path.join(dir, "lib", "map.js"), "let a = 1;\nvar b = 2;\n");
      await runGit([...identity, "commit", "-am", "fix"], { cwd: dir });
      const commit = (await runGit(["rev-parse", "HEAD"], { cwd: dir })).trim();

      /** @type {any[]} */
      const queries = [];
      const pool = {
        query: async (/** @type {string} */ text, /** @type {any[]} */ values) => {
          queries.push({ text, values });
          return { rows: [], rowCount: 1 };
        }
      };
      const config = /** @type {any} */ ({
        workerId: "w1",
        targetRepoDir: dir,
        sonar: { hostUrl: "https://sonarcloud.io", targetProjectKey: "bot_async" },
        github: { token: "tok", targetRepo: REPO, owner: "bot", baseBranch: "main", maxOpenPrs: 10 }
      });
      const deps = createOpenPrDeps({ config, pool, task: { id: "7", job_id: "3" }, ticket: "42" });
      assert.equal(deps.repo, REPO);
      assert.deepEqual(await deps.diffStat({ commit, file: "lib/map.js" }), { added: 1, deleted: 1 });
      assert.match(await deps.readTemplate(), /Fixes SonarQube issues/);
      await deps.recordEvent("duplicate_pr", { kept: 1 });
      assert.equal(await deps.fencedUpdate({ taskId: "7", ticket: "42", fields: { step: "pr_open" } }), true);
      assert.deepEqual(queries[0].values.slice(0, 5), ["3", "7", "w1", "42", "duplicate_pr"]);
      assert.match(queries[1].text, /UPDATE tasks/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
