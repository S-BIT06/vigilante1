// @ts-check
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { SonarError, trimTrailingSlashes } from "../shared/sonar.js";
import { installEnv, runCommand } from "./command.js";
import { headCommit } from "./checkout.js";
import { shellWord } from "../control/testMap.js";
import { assertSafeRef, runGit } from "./git.js";
import { redact } from "../shared/redact.js";
import { RetryLater } from "../shared/retryLater.js";
import { linkNodeModules } from "./worktree.js";

/**
 * Runs SonarQube's scanner on this machine and waits until SonarQube Cloud has read the report.
 *
 * SonarQube Cloud's Free plan analyses the main branch and pull requests into it, and no other
 * branch, so a fix is scanned as the pull request it belongs to. The scan runs in a clone of its own:
 * the scanner reads the Git history itself and does not understand linked worktrees.
 */

/** A small server that has to use swap can need more than half an hour for a whole repository. */
export const SCAN_TIMEOUT_MS = 45 * 60_000;
export const REPORT_TIMEOUT_MS = 15 * 60_000;
const AUTOMATIC_ANALYSIS = /automatic analysis is enabled/i;
const SCANNER_BIN = path.join(path.dirname(createRequire(import.meta.url).resolve("@sonar/scan/package.json")), "bin", "sonar-scanner.js");
const ERROR_LINES = 6;
const TURN_OFF = "Turn off Automatic Analysis in SonarQube, under Administration > Analysis Method of the project.";

/**
 * @typedef {Object} PullRequestRef
 * @property {number} number
 * @property {string} branch
 * @property {string} base
 */

/**
 * @param {string} message Why the scan did not happen, or why SonarQube refused the report.
 * @returns {RetryLater}
 */
function scanFailed(message) {
  return new RetryLater("analysis_failed", message);
}

/**
 * @param {string} message
 * @returns {RetryLater}
 */
function tookTooLong(message) {
  return new RetryLater("analysis_timeout", message);
}

/**
 * @typedef {Object} ScannerOptions
 * @property {import("../shared/config.js").Config} config
 * @property {Pick<ReturnType<typeof import("../shared/sonar.js").createSonarClient>, "ceTask"|"pullRequests"|"projectAnalyses"|"mainBranch">} sonar
 * @property {NodeJS.ProcessEnv} [env] SONAR_SCANNER_BIN in it replaces the scanner, for tests.
 * @property {typeof runCommand} [run]
 * @property {() => number} [now]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 * @property {number} [reportTimeoutMs]
 */

/**
 * @param {string} output
 * @returns {string} The scanner's own error lines, or the end of its output.
 */
function scannerErrors(output) {
  const lines = output.split(/\r?\n/).filter((line) => line.trim() !== "");
  const errors = lines.filter((line) => /\bERROR\b/.test(line));
  return (errors.length > 0 ? errors : lines).slice(-ERROR_LINES).join("\n");
}

/**
 * @param {string} text Content of report-task.txt: one "key=value" per line.
 * @returns {string|null}
 */
export function taskIdOf(text) {
  return /^ceTaskId=(.+)$/m.exec(text)?.[1].trim() ?? null;
}

/**
 * @param {ScannerOptions} options
 */
export function createScanner({
  config,
  sonar,
  env = process.env,
  run = runCommand,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log,
  reportTimeoutMs = REPORT_TIMEOUT_MS
}) {
  const repoDir = path.resolve(config.targetRepoDir);
  const scanDir = `${repoDir}-scan-${config.workerId}`;
  /** Holds the base commit this server scanned last. */
  const ownScanFile = path.join(scanDir, ".git", "vigilante-base-scan");
  const { targetProjectKey: projectKey, organization, hostUrl, token } = config.sonar;

  /**
   * Puts one commit into the scan clone, on a branch with the right name, next to the base branch it
   * is compared with. Everything comes from the checkout on this disk, so no key is needed.
   * @param {{ commit: string, branch: string }} args
   */
  async function prepareClone({ commit, branch }) {
    const base = config.github.baseBranch;
    assertSafeRef("branch", branch);
    assertSafeRef("base branch", base);
    assertSafeRef("commit", commit);
    if (!(await stat(path.join(scanDir, ".git")).catch(() => null))) {
      await rm(scanDir, { recursive: true, force: true });
      await mkdir(scanDir, { recursive: true });
      await runGit(["init", "--quiet"], { cwd: scanDir });
      await runGit(["remote", "add", "origin", `https://github.com/${config.github.targetRepo}.git`], { cwd: scanDir });
    }
    await runGit(["update-ref", "refs/scan/head", commit], { cwd: repoDir });
    await runGit(["fetch", "--quiet", "--no-tags", repoDir, "+refs/scan/head:refs/scan/head", `+refs/remotes/origin/${base}:refs/remotes/origin/${base}`], { cwd: scanDir });
    await runGit(["checkout", "--quiet", "--force", "-B", branch, "refs/scan/head"], { cwd: scanDir });
    await rm(path.join(scanDir, ".scannerwork"), { recursive: true, force: true });
    await linkNodeModules({ repoDir, dir: scanDir });
  }

  /**
   * @param {{ commit: string, pullRequest?: PullRequestRef }} args
   * @returns {string}
   */
  function scanCommand({ commit, pullRequest }) {
    /** @type {Record<string, string|number>} */
    const settings = {
      "sonar.host.url": trimTrailingSlashes(hostUrl),
      "sonar.organization": organization,
      "sonar.projectKey": projectKey,
      "sonar.scm.revision": commit,
      ...(pullRequest
        ? {
            "sonar.pullrequest.key": pullRequest.number,
            "sonar.pullrequest.branch": pullRequest.branch,
            "sonar.pullrequest.base": pullRequest.base,
            // Vigilante sends no coverage report, so SonarQube would count every changed line as uncovered
            // and fail the gate. Whether a test covers the file is said in the pull request instead.
            "sonar.coverage.exclusions": "**/*"
          }
        : {})
    };
    const flags = Object.entries(settings).map(([name, value]) => shellWord(`-D${name}=${value}`));
    return [process.execPath, env.SONAR_SCANNER_BIN || SCANNER_BIN].map(shellWord).concat(flags).join(" ");
  }

  /**
   * @param {{ commit: string, branch: string, pullRequest?: PullRequestRef }} args
   * @returns {Promise<{ taskId: string }|{ automatic: true }>} "automatic": SonarQube Cloud scans this project itself and refuses other scans.
   */
  async function upload({ commit, branch, pullRequest }) {
    await prepareClone({ commit, branch });
    const outcome = await run({
      command: scanCommand({ commit, pullRequest }),
      cwd: scanDir,
      env: { ...installEnv(env), SONAR_TOKEN: token },
      timeoutMs: SCAN_TIMEOUT_MS
    });
    if (outcome.timedOut) throw tookTooLong("The SonarQube scan took too long");
    if (outcome.exitCode !== 0) {
      if (AUTOMATIC_ANALYSIS.test(outcome.output)) return { automatic: true };
      throw scanFailed(`The SonarQube scan failed: ${redact(scannerErrors(outcome.output), [token])}`);
    }
    const taskId = taskIdOf(await readFile(path.join(scanDir, ".scannerwork", "report-task.txt"), "utf8").catch(() => ""));
    if (!taskId) throw scanFailed("The SonarQube scan ended without a report");
    return { taskId };
  }

  /**
   * @param {() => Promise<boolean>} isDone
   * @param {() => Error} tooLate The error when it takes too long.
   */
  async function waitUntil(isDone, tooLate) {
    const deadline = now() + reportTimeoutMs;
    while (!(await isDone())) {
      if (now() >= deadline) throw tooLate();
      await sleep(config.analysisPollMs);
    }
  }

  /** @param {string} taskId */
  async function waitForReport(taskId) {
    await waitUntil(async () => {
      const task = await sonar.ceTask(taskId);
      if (task.status === "FAILED" || task.status === "CANCELED") {
        throw scanFailed(`SonarQube could not read the scan: ${redact(task.errorMessage ?? task.status, [token])}`);
      }
      return task.status === "SUCCESS";
    }, () => tookTooLong("SonarQube's report took too long"));
  }

  /**
   * Scans one commit as a pull request and waits for the result.
   * @param {{ commit: string, pullRequest: PullRequestRef }} args
   * @returns {Promise<void>}
   */
  async function scanPullRequest({ commit, pullRequest }) {
    log?.("sonar scan", { commit, pullRequest: pullRequest.number });
    const result = await upload({ commit, branch: pullRequest.branch, pullRequest });
    if ("taskId" in result) return waitForReport(result.taskId);
    log?.("sonar scans this project itself; waiting for it", { pullRequest: pullRequest.number });
    await waitUntil(
      async () => (await sonar.pullRequests(projectKey)).some((pr) => String(pr.key) === String(pullRequest.number) && pr.commit?.sha === commit),
      () => new RetryLater("automatic_analysis", `SonarQube scans this project itself and refuses other scans, but it did not check the pull request. ${TURN_OFF}`)
    );
  }

  /**
   * Makes sure SonarQube knows the issues of the checkout's commit on the base branch, and scans it when not.
   * Only a scan of this server counts: another scanner can miss issues that this one finds, and they
   * would then count as new on every pull request.
   * @param {() => Promise<unknown>} [beforeScan] Called only when a scan is needed, to install packages for example.
   * @returns {Promise<"known"|"scanned"|"automatic">}
   */
  async function ensureBaseAnalysis(beforeScan) {
    const base = config.github.baseBranch;
    const main = await sonar.mainBranch(projectKey);
    if (main !== null && main !== base) {
      throw scanFailed(`SonarQube's main branch for this project is "${main}", but the repository is connected on "${base}". Fixes can only be checked on pull requests into SonarQube's main branch, so connect "${main}" or rename the main branch in SonarQube.`);
    }
    const commit = await headCommit(repoDir);
    const analyses = await sonar.projectAnalyses({ projectKey }).catch((/** @type {unknown} */ error) => {
      if (error instanceof SonarError && error.status === 404) return [];
      throw error;
    });
    const ownScan = await readFile(ownScanFile, "utf8").catch(() => "");
    if (ownScan === commit && analyses.some((analysis) => analysis.revision === commit)) return "known";
    await beforeScan?.();
    log?.("sonar scan", { commit, branch: base });
    const result = await upload({ commit, branch: base });
    if ("taskId" in result) {
      await waitForReport(result.taskId);
      await writeFile(ownScanFile, commit);
      return "scanned";
    }
    if (analyses.length === 0) throw tookTooLong("SonarQube scans this project itself and has not finished its first analysis yet");
    return "automatic";
  }

  return { scanPullRequest, ensureBaseAnalysis };
}
