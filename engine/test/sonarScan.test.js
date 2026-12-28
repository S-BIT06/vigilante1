// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGit } from "../src/worker/git.js";
import { createScanner, taskIdOf } from "../src/worker/sonarScan.js";
import { RetryLater } from "../src/shared/retryLater.js";
import { SonarError } from "../src/shared/sonar.js";
import { commitAll, withFiles, writeFiles } from "./support/tempRepo.js";

const FAKE_SCANNER = fileURLToPath(new URL("./fixtures/fake-sonar-scanner.js", import.meta.url));
const TOKEN = "sonar-token-for-tests";

/**
 * A checkout with the base branch and one fix, and a scanner over the fake scanner program.
 * @param {(t: { dir: string, base: string, fix: string, scanner: ReturnType<typeof createScanner>, scans: () => Promise<any[]>, waits: number[] }) => Promise<void>} use
 * @param {Partial<import("../src/worker/sonarScan.js").ScannerOptions["sonar"]>} [answers]
 */
function withScanner(use, answers = {}) {
  return withFiles({ "repo/a.js": "var a;\n", "repo/node_modules/x/index.js": "", "repo/.gitignore": "node_modules\n" }, async (dir) => {
    const repoDir = path.join(dir, "repo");
    const base = await commitAll(repoDir, "base");
    await runGit(["update-ref", "refs/remotes/origin/main", base], { cwd: repoDir });
    await writeFiles(repoDir, { "a.js": "let a;\n" });
    const fix = await commitAll(repoDir, "fix");
    let time = 0;
    /** @type {number[]} */
    const waits = [];
    const scanner = createScanner({
      config: /** @type {any} */ ({
        targetRepoDir: repoDir, workerId: "w1", analysisPollMs: 20_000,
        sonar: { hostUrl: "https://sonar.test/", token: TOKEN, organization: "org", targetProjectKey: "me_app" },
        github: { targetRepo: "me/app", baseBranch: "main", token: "gh" }
      }),
      sonar: {
        ceTask: async (id) => ({ id, status: "SUCCESS" }),
        pullRequests: async () => [],
        projectAnalyses: async () => [],
        mainBranch: async () => "main",
        ...answers
      },
      env: { ...process.env, SONAR_SCANNER_BIN: FAKE_SCANNER, GITHUB_TOKEN: "gh" },
      now: () => time,
      sleep: async (ms) => {
        waits.push(ms);
        time += ms;
      }
    });
    const scans = async () => (await readFile(path.join(dir, "fake-scanner.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    await use({ dir, base, fix, scanner, scans, waits });
  });
}

/** @param {string} commit */
const asPullRequest = (commit) => ({ commit, pullRequest: { number: 12, branch: "fix/task-7-t42", base: "main" } });

/** @param {string} reason @param {RegExp} message */
const retry = (reason, message) => (/** @type {unknown} */ error) => {
  assert.ok(error instanceof RetryLater);
  assert.equal(error.reason, reason);
  assert.match(error.message, message);
  assert.doesNotMatch(error.message, new RegExp(TOKEN));
  return true;
};

describe("worker/sonarScan scanPullRequest", () => {
  it("scans the fix as its pull request in a clone of its own, with the key only in the environment", () => {
    /** @type {string[]} */
    const asked = [];
    return withScanner(
      async ({ dir, fix, base, scanner, scans }) => {
        await scanner.scanPullRequest(asPullRequest(fix));
        const [scan] = await scans();
        assert.equal(scan.cwd, path.join(dir, "repo-scan-w1"));
        assert.equal(scan.branch, "fix/task-7-t42");
        assert.equal(scan.token, TOKEN);
        assert.ok(!scan.argv.join(" ").includes(TOKEN));
        for (const flag of [
          "sonar.host.url=https://sonar.test", "sonar.organization=org", "sonar.projectKey=me_app", `sonar.scm.revision=${fix}`,
          "sonar.pullrequest.key=12", "sonar.pullrequest.branch=fix/task-7-t42", "sonar.pullrequest.base=main", "sonar.coverage.exclusions=**/*"
        ]) assert.ok(scan.argv.includes(`-D${flag}`), flag);

        assert.equal(await readFile(path.join(scan.cwd, "a.js"), "utf8"), "let a;\n");
        assert.equal((await runGit(["rev-parse", "origin/main"], { cwd: scan.cwd })).trim(), base, "the base to compare with is there");
        assert.equal((await runGit(["remote", "get-url", "origin"], { cwd: scan.cwd })).trim(), "https://github.com/me/app.git");
        assert.equal((await runGit(["status", "--porcelain"], { cwd: scan.cwd })).trim().replace("?? .scannerwork/", ""), "", "linked packages are no change");
        assert.deepEqual(asked, [`ce-${fix}`]);
        await scanner.scanPullRequest(asPullRequest(fix));
        assert.equal((await scans()).length, 2, "the clone is used again");
      },
      {
        ceTask: async (id) => {
          asked.push(id);
          return { id, status: "SUCCESS" };
        }
      }
    );
  });

  it("waits for SonarQube to read the report", () => {
    const states = ["PENDING", "IN_PROGRESS", "SUCCESS"];
    return withScanner(
      async ({ fix, scanner, waits }) => {
        await scanner.scanPullRequest(asPullRequest(fix));
        assert.deepEqual(waits, [20_000, 20_000]);
      },
      { ceTask: async (id) => ({ id, status: states.shift() ?? "SUCCESS" }) }
    );
  });

  it("gives up after 15 minutes, and says why when SonarQube refuses the report", async () => {
    await withScanner(async ({ fix, scanner }) => {
      await assert.rejects(scanner.scanPullRequest(asPullRequest(fix)), retry("analysis_timeout", /SonarQube's report took too long/));
    }, { ceTask: async (id) => ({ id, status: "PENDING" }) });
    await withScanner(async ({ fix, scanner }) => {
      await assert.rejects(scanner.scanPullRequest(asPullRequest(fix)), retry("analysis_failed", /could not read the scan: over the line limit/));
    }, { ceTask: async (id) => ({ id, status: "FAILED", errorMessage: "over the line limit" }) });
  });

  it("shows the scanner's own error lines, without the key", () =>
    withScanner(async ({ dir, fix, scanner }) => {
      await writeFile(path.join(dir, "fake-scanner-error"), `INFO start\nERROR Not authorized with ${TOKEN}\nINFO end\n`);
      await assert.rejects(scanner.scanPullRequest(asPullRequest(fix)), retry("analysis_failed", /^The SonarQube scan failed: ERROR Not authorized with \[REDACTED\]$/));
    }));

  it("waits for SonarQube's own analysis of the commit when the project is scanned automatically", () => {
    let polls = 0;
    /** @type {string} */
    let wanted = "";
    return withScanner(
      async ({ dir, fix, scanner }) => {
        wanted = fix;
        await writeFile(path.join(dir, "fake-scanner-error"), "ERROR You are running CI analysis while Automatic Analysis is enabled.\n");
        await scanner.scanPullRequest(asPullRequest(fix));
        assert.equal(polls, 3);
      },
      {
        pullRequests: async () => {
          polls += 1;
          return [{ key: "12", commit: { sha: polls < 3 ? "an older commit" : wanted } }];
        }
      }
    );
  });

  it("says which SonarQube setting to change when its own analysis of the pull request never comes", () =>
    withScanner(async ({ dir, fix, scanner }) => {
      await writeFile(path.join(dir, "fake-scanner-error"), "Automatic Analysis is enabled\n");
      await assert.rejects(scanner.scanPullRequest(asPullRequest(fix)), retry("automatic_analysis", /Turn off Automatic Analysis/));
    }, { pullRequests: async () => [] }));
});

describe("worker/sonarScan ensureBaseAnalysis", () => {
  it("scans a commit that only another scanner has seen, and then leaves it alone", async () => {
    /** @type {any[]} */
    const analyses = [];
    await withScanner(async ({ fix, scanner, scans }) => {
      analyses.push({ key: "k", date: "", revision: fix });
      assert.equal(await scanner.ensureBaseAnalysis(), "scanned");
      assert.equal(await scanner.ensureBaseAnalysis(async () => assert.fail("nothing to prepare")), "known");
      assert.equal((await scans()).length, 1);
    }, { projectAnalyses: async () => analyses });
  });

  it("prepares and scans the main branch when SonarQube has not seen the commit, or not the project", () => {
    let prepared = 0;
    return withScanner(
      async ({ scanner, scans }) => {
        assert.equal(await scanner.ensureBaseAnalysis(async () => (prepared += 1)), "scanned");
        assert.equal(prepared, 1);
        const [scan] = await scans();
        assert.equal(scan.branch, "main");
        assert.ok(!scan.argv.some((/** @type {string} */ arg) => arg.includes("pullrequest") || arg.includes("coverage")));
      },
      {
        projectAnalyses: async () => {
          throw new SonarError("not found", { status: 404, endpoint: "/x" });
        }
      }
    );
  });

  it("uses the last automatic analysis, and waits when there is none yet", async () => {
    await withScanner(async ({ dir, scanner }) => {
      await writeFile(path.join(dir, "fake-scanner-error"), "Automatic Analysis is enabled\n");
      assert.equal(await scanner.ensureBaseAnalysis(), "automatic");
    }, { projectAnalyses: async () => [{ key: "k", date: "", revision: "older" }] });
    await withScanner(async ({ dir, scanner }) => {
      await writeFile(path.join(dir, "fake-scanner-error"), "Automatic Analysis is enabled\n");
      await assert.rejects(scanner.ensureBaseAnalysis(), retry("analysis_timeout", /not finished its first analysis/));
    });
  });

  it("explains that fixes can only be checked against SonarQube's main branch", () =>
    withScanner(async ({ scanner }) => {
      await assert.rejects(scanner.ensureBaseAnalysis(), retry("analysis_failed", /main branch for this project is "trunk", but the repository is connected on "main"/));
    }, { mainBranch: async () => "trunk" }));
});

describe("worker/sonarScan taskIdOf", () => {
  it("reads the task id from the scanner's report file", () => {
    assert.equal(taskIdOf("projectKey=p\nceTaskId=AZ-1\r\nceTaskUrl=u\n"), "AZ-1");
    assert.equal(taskIdOf("projectKey=p\n"), null);
  });
});
