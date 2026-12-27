// @ts-check
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMON_LABEL, createGithub, labelFor, MIN_PR_INTERVAL_MS, RepoRefusedError, UNTESTED_LABEL } from "../src/shared/github.js";

const FAKE_GH = fileURLToPath(new URL("./fixtures/fake-gh.js", import.meta.url));
const TOKEN = "fake-gh-token-for-tests";
const REPO = "bot/async";
const PR_URL = "https://github.com/bot/async/pull/12";

/** @type {string} */
let workDir;
/** @type {string} */
let binDir;
/** @type {string} */
let logFile;
let counter = 0;

before(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "gh-test-"));
  binDir = path.join(workDir, "bin");
  await mkdir(binDir);
  await symlink(FAKE_GH, path.join(binDir, "gh"));
});

after(async () => {
  await rm(workDir, { recursive: true, force: true });
});

beforeEach(async () => {
  logFile = path.join(workDir, `calls-${counter++}.jsonl`);
  await writeFile(logFile, "");
});

/**
 * Environment with the fake gh first on PATH.
 * @param {Record<string, string>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
function fakeEnv(extra = {}) {
  return { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, FAKE_GH_LOG: logFile, FAKE_GH_PR_URL: PR_URL, ...extra };
}

/** @returns {Promise<Array<{ argv: string[], token: string|null }>>} */
async function calls() {
  const text = await readFile(logFile, "utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * @param {Record<string, string>} [extra]
 * @param {Partial<Parameters<typeof createGithub>[0]>} [options]
 */
function client(extra = {}, options = {}) {
  return createGithub({ token: TOKEN, repo: REPO, baseBranch: "main", env: fakeEnv(extra), ...options });
}

const PR = { repo: REPO, head: "fix/task-7-t42", title: "Fix SonarQube issues in lib/map.js", body: "Body text", label: labelFor("7") };

describe("shared/github createDraftPr", () => {
  it("always names the repo and the connected branch, as a draft with both labels", async () => {
    const github = client({}, { baseBranch: "develop" });
    const pr = await github.createDraftPr(PR);
    assert.deepEqual(pr, { repo: REPO, number: 12, url: PR_URL, isDraft: true, headRefName: "fix/task-7-t42", createdAt: pr.createdAt });

    const all = await calls();
    const create = all.find((call) => call.argv[0] === "pr" && call.argv[1] === "create");
    assert.ok(create);
    const { argv } = create;
    assert.equal(argv[argv.indexOf("--repo") + 1], REPO);
    assert.equal(argv[argv.indexOf("--base") + 1], "develop");
    assert.equal(argv[argv.indexOf("--head") + 1], "fix/task-7-t42");
    assert.deepEqual(argv.filter((_value, index) => argv[index - 1] === "--label"), ["vigilante-task-7", COMMON_LABEL]);
    assert.ok(argv.includes("--draft"));
    for (const call of all.filter((c) => c.argv[0] === "pr" || c.argv[0] === "label")) {
      assert.equal(call.argv[call.argv.indexOf("--repo") + 1], REPO, call.argv.join(" "));
    }
    assert.deepEqual(all[0].argv, ["api", `repos/${REPO}`], "push permission is checked first");
  });

  it("creates the labels first, and gives gh the token only as GH_TOKEN", async () => {
    await client().createDraftPr(PR);
    const all = await calls();
    const kinds = all.map((call) => `${call.argv[0]} ${call.argv[1]}`);
    assert.deepEqual(kinds, ["api repos/bot/async", "label create", "label create", "pr create"]);
    assert.ok(all[1].argv.includes("--force"));
    assert.ok(all.every((call) => call.token === TOKEN));
    assert.ok(all.every((call) => !call.argv.join(" ").includes(TOKEN)));
  });

  it("refuses every repo but the one it was made for, such as the upstream of a fork", async () => {
    await assert.rejects(client().createDraftPr({ ...PR, repo: "caolan/async" }), (error) => {
      assert.ok(error instanceof RepoRefusedError);
      assert.match(error.message, /this job works on bot\/async/);
      return true;
    });
    assert.deepEqual(await calls(), [], "GitHub was not even asked");
  });

  it("refuses a repo the token may not push to, an archived one, and one that was renamed", async () => {
    /** @type {Array<[object, RegExp]>} */
    const cases = [
      [{ permissions: { push: false } }, /no permission to push/],
      [{}, /no permission to push/],
      [{ permissions: { push: true }, archived: true }, /is archived/],
      [{ permissions: { push: true }, full_name: "bot/async-2" }, /now called bot\/async-2/]
    ];
    for (const [answer, expected] of cases) {
      await assert.rejects(client({ FAKE_GH_REPO_API: JSON.stringify(answer) }).createDraftPr(PR), expected);
    }
    assert.ok((await calls()).every((call) => call.argv[0] === "api"), "nothing was written");
  });

  it("uses only repositories of the configured owner when one is set", async () => {
    await client({}, { owner: "BOT" }).createDraftPr(PR);
    await assert.rejects(client({}, { owner: "other" }).createDraftPr(PR), /only repositories of other/);
  });

  it("refuses when it cannot check the repo, and a name that is not owner/name", async () => {
    await assert.rejects(client({ FAKE_GH_FAIL: "api repos/bot/async", FAKE_GH_FAIL_MESSAGE: "not found" }).createDraftPr(PR), /Cannot check bot\/async/);
    await assert.rejects(client().createDraftPr({ ...PR, repo: "not-a-repo" }), /expected owner\/name/);
    await assert.rejects(client().createDraftPr({ ...PR, repo: "a/b c" }), RepoRefusedError);
  });

  it("checks the repo once per client", async () => {
    const github = client();
    await github.findPrByLabel({ repo: REPO, label: "x" });
    await github.findPrByLabel({ repo: REPO, label: "x" });
    assert.equal((await calls()).filter((call) => call.argv[0] === "api").length, 1);
  });

  it("fails when gh prints no pull request URL", async () => {
    await assert.rejects(client({ FAKE_GH_PR_URL: "created something" }).createDraftPr(PR), /did not print a pull request URL/);
  });

  it("masks the token in a gh failure", async () => {
    const github = client({ FAKE_GH_FAIL: "pr create", FAKE_GH_FAIL_MESSAGE: `HTTP 403 for ${TOKEN}` });
    await assert.rejects(github.createDraftPr(PR), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^gh pr create failed: HTTP 403 for \[REDACTED\]$/);
      return true;
    });
  });

  it("allows at most one PR per interval, waiting for the rest", async () => {
    let time = 1_000_000;
    /** @type {number[]} */
    const sleeps = [];
    const github = client({}, {
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
        time += ms;
      }
    });
    await github.createDraftPr(PR);
    time += 20_000;
    await github.createDraftPr({ ...PR, head: "fix/task-8-t43", label: labelFor("8") });
    assert.deepEqual(sleeps, [MIN_PR_INTERVAL_MS - 20_000]);
    time += MIN_PR_INTERVAL_MS;
    await github.createDraftPr({ ...PR, head: "fix/task-9-t44", label: labelFor("9") });
    assert.equal(sleeps.length, 1, "no wait once a full interval has passed");
  });
});

describe("shared/github PR lookup and changes", () => {
  const listed = JSON.stringify([
    { number: 3, url: "https://github.com/bot/async/pull/3", isDraft: false, headRefName: "fix/task-7-t10", createdAt: "2026-12-20T01:00:00Z" },
    { number: 9, url: "https://github.com/bot/async/pull/9", isDraft: true, headRefName: "fix/task-7-t12", createdAt: "2026-12-20T02:00:00Z" }
  ]);

  it("findPrByLabel returns null when no PR has the label", async () => {
    assert.equal(await client().findPrByLabel({ repo: REPO, label: "vigilante-task-7" }), null);
  });

  it("lists open PRs with the label, newest first, and asks only for that repo and label", async () => {
    const github = client({ FAKE_GH_PRS: listed });
    const prs = await github.listPrsByLabel({ repo: REPO, label: "vigilante-task-7" });
    assert.deepEqual(prs.map((pr) => pr.number), [9, 3]);
    assert.equal(prs[0].repo, REPO);
    assert.equal(prs[0].isDraft, true);
    assert.equal((await github.findPrByLabel({ repo: REPO, label: "vigilante-task-7" }))?.number, 9);
    const list = (await calls()).find((call) => call.argv[1] === "list");
    assert.ok(list);
    assert.equal(list.argv[list.argv.indexOf("--repo") + 1], REPO);
    assert.equal(list.argv[list.argv.indexOf("--label") + 1], "vigilante-task-7");
  });

  it("updatePr replaces the text, and labels only an untested change", async () => {
    const github = client();
    await github.updatePr({ repo: REPO, number: 12, body: "done", untested: false });
    await github.updatePr({ repo: REPO, number: 13, body: "careful", untested: true });
    const edits = (await calls()).filter((call) => call.argv[1] === "edit").map((call) => call.argv);
    assert.deepEqual(edits, [
      ["pr", "edit", "12", "--repo", REPO, "--body", "done"],
      ["pr", "edit", "13", "--repo", REPO, "--body", "careful", "--add-label", UNTESTED_LABEL]
    ]);
  });

  it("closePr names the repo and the PR number", async () => {
    await client().closePr({ repo: REPO, number: 3, comment: "duplicate" });
    const close = (await calls()).find((call) => call.argv[1] === "close");
    assert.deepEqual(close?.argv, ["pr", "close", "3", "--repo", REPO, "--comment", "duplicate"]);
  });

  it("counts open Vigilante PRs, and lists every one with its state", async () => {
    const github = client({ FAKE_GH_PRS: '[{"number":3,"url":"u3","state":"CLOSED"},{"number":4,"url":"u4","state":"OPEN"}]' });
    assert.equal(await github.countOpenPrs(REPO), 2);
    assert.equal((await github.listOurPrs(REPO))[0].state, "CLOSED");
    const lists = (await calls()).filter((call) => call.argv[1] === "list").map(({ argv }) => [argv[argv.indexOf("--label") + 1], argv[argv.indexOf("--state") + 1]]);
    assert.deepEqual(lists, [[COMMON_LABEL, "open"], [COMMON_LABEL, "all"]]);
  });

  it("labelFor builds the label from the task id", () => {
    assert.equal(labelFor("42"), "vigilante-task-42");
  });

  it("runs the real gh program from PATH when no runner is given", async () => {
    const github = createGithub({ token: TOKEN, repo: REPO, baseBranch: "main", env: fakeEnv() });
    assert.equal(await github.findPrByLabel({ repo: REPO, label: "x" }), null);
  });

  it("accepts a replacement runner and passes it the arguments and the token", async () => {
    /** @type {Array<{ args: string[], token: string|undefined }>} */
    const seen = [];
    const github = createGithub({
      token: TOKEN,
      repo: REPO,
      baseBranch: "main",
      owner: "bot",
      run: async (args, env) => {
        seen.push({ args, token: env.GH_TOKEN });
        return args[0] === "api" ? '{"permissions":{"push":true}}' : "[]";
      }
    });
    assert.deepEqual(await github.listPrsByLabel({ repo: REPO, label: "l" }), []);
    assert.equal(seen[0].token, TOKEN);
    assert.deepEqual(seen[0].args, ["api", "repos/bot/async"]);
  });
});

describe("shared/github read-only repo calls", () => {
  it("reads a repo endpoint with gh api and parses it", async () => {
    const info = await client({ FAKE_GH_REPO_API: '{"permissions":{"push":false}}' }).getRepoJson(REPO);
    assert.deepEqual(info, { permissions: { push: false } });
    assert.deepEqual((await calls())[0].argv, ["api", `repos/${REPO}`]);
    assert.equal((await calls())[0].token, TOKEN);
  });

  it("refuses a bad repo or a suffix that is not a path under the repo", async () => {
    await assert.rejects(client().getRepoJson("not a repo"), RepoRefusedError);
    for (const suffix of ["/../../user", "actions", "/a b", "/x;y"]) {
      await assert.rejects(client().getRepoJson(REPO, suffix), RepoRefusedError, suffix);
    }
  });

  it("exposes the write check", async () => {
    await client().assertWritable(REPO);
    await assert.rejects(client({ FAKE_GH_REPO_API: "{}" }).assertWritable(REPO), RepoRefusedError);
  });
});
