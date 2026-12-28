// @ts-check
import path from "node:path";
import { markIssuesVerified, recordEvent } from "../shared/db.js";
import { redact } from "../shared/redact.js";
import { RetryLater } from "../shared/retryLater.js";
import { createSonarClient, SonarError, toBareRuleKey } from "../shared/sonar.js";
import { failureLines, runCommand, strippedEnv } from "./command.js";
import { runGit } from "./git.js";
import { judge, runRuleCheck } from "./ruleCheck.js";
import { createScanner } from "./sonarScan.js";
import { baseRefOf, removeWorktree } from "./worktree.js";

/**
 * The Verifier (docs/ARCHITECTURE.md section 8). It decides whether a pushed fix is good. Tirion's
 * own "done" is never trusted: build and tests run again here, and SonarQube has the last word.
 *
 * Order of checks, cheapest first: build, tests, the issues are gone, then a draft pull request is
 * opened, scanned, and judged by SonarQube (quality gate, no new issues). SonarQube Cloud's Free plan
 * checks pull requests only, and lists only what they add; that the old issues are gone is therefore
 * checked here, by running the same rules on the file before and after. Every external call is a dependency.
 */

/**
 * @typedef {Object} VerifyTask
 * @property {string|number} id
 * @property {string|number} ticket The ticket the caller holds; the fenced write checks it.
 * @property {string} file
 */

/**
 * @typedef {Object} VerifyIssue A task_issues row.
 * @property {string} issue_key
 * @property {string} rule Bare ("S3504") or full ("javascript:S3504") key.
 * @property {string} message
 * @property {number} line
 * @property {boolean} [deferred] Deferred issues are not part of this task and are skipped.
 */

/**
 * @typedef {Object} VerifierSonar
 * @property {ReturnType<typeof createSonarClient>["qualityGateStatus"]} qualityGateStatus
 * @property {ReturnType<typeof createSonarClient>["searchIssues"]} searchIssues
 */

/**
 * @typedef {Object} VerifierDeps
 * @property {string} projectKey SonarQube project key of the connected repository.
 * @property {VerifierSonar} sonar
 * @property {NodeJS.ProcessEnv} env Worker environment. Only a few names reach the repository's own code.
 * @property {(file: string) => Promise<import("./repoChecks.js").FileChecks>} checksFor
 * @property {(args: { command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number }) => Promise<import("./command.js").CommandRun>} runCommand
 * @property {(args: { file: string, commit: string, worktreeDir: string, rules: string[] }) => Promise<import("./ruleCheckCli.js").RuleReports>} checkRules
 * @property {(args: { taskId: string|number, ticket: string|number, issueKeys: string[] }) => Promise<boolean>} markIssuesVerified False when the ticket is stale.
 * @property {(args: { commit: string, pullRequest: import("./sonarScan.js").PullRequestRef }) => Promise<void>} scanPullRequest
 * @property {(dir: string) => Promise<void>} removeWorktree
 * @property {(kind: string, detail: Record<string, any>) => Promise<void>} [recordEvent]
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 * @property {string[]} [secrets] Values to mask in error text.
 * @property {number} [commandTimeoutMs]
 * @property {Set<string>} [passed] Commits whose checks on this machine passed. A verification that is repeated because SonarQube was slow then skips them.
 */

/**
 * @typedef {{ result: "pass" }
 *   | { result: "fail", reason: string, error: string }
 *   | { result: "retryable", reason: string }} VerifyResult
 * Fail reasons: build_failed, tests_failed, issue_still_present, gate_failed, and "fenced" (the ticket
 * is stale: drop the task and write nothing more). Retryable reasons never use an attempt:
 * analysis_timeout, analysis_failed, automatic_analysis, sonar_unavailable, pr_limit. A retryable result keeps the worktree; the others remove it.
 */

export const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const ERROR_MAX_LINES = 15;

/** @type {VerifyResult} */
const FENCED = { result: "fail", reason: "fenced", error: "ticket is no longer current" };

/**
 * @param {string} text
 * @returns {string}
 */
function clipLines(text) {
  return text.split("\n").slice(0, ERROR_MAX_LINES).join("\n");
}

/**
 * @param {{ status?: string, conditions?: any[] }} gate
 * @returns {string} One line per failing condition, at most 15 lines.
 */
export function describeGate(gate) {
  const failing = (gate.conditions ?? []).filter((condition) => condition.status === "ERROR");
  if (failing.length === 0) return `Quality gate status is ${gate.status ?? "unknown"}`;
  const lines = failing.map(
    (c) => `Quality gate condition failed: ${c.metricKey} is ${c.actualValue} (limit ${c.errorThreshold}, comparator ${c.comparator})`
  );
  return clipLines(lines.join("\n"));
}

/**
 * @typedef {Object} Context
 * @property {VerifyTask} task
 * @property {VerifyIssue[]} issues The task's own issues, without the deferred ones.
 * @property {string} commit
 * @property {string} worktreeDir
 * @property {() => Promise<import("./sonarScan.js").PullRequestRef>} openDraft
 * @property {VerifierDeps} deps
 * @property {import("./sonarScan.js").PullRequestRef|null} pullRequest
 */

/** A check returns a result that ends the verification, or null to go on. */

/**
 * @param {Context} ctx
 * @param {string|null} command
 * @param {{ reason: string, what: string }} labels
 * @returns {Promise<VerifyResult|null>}
 */
async function mustPass({ worktreeDir, deps }, command, { reason, what }) {
  if (!command) return null;
  const timeoutMs = deps.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const run = await deps.runCommand({ command, cwd: worktreeDir, env: { ...strippedEnv(deps.env), CI: "true" }, timeoutMs });
  if (run.timedOut) return { result: "fail", reason, error: `${what} timed out after ${timeoutMs / 60_000} minutes` };
  if (run.exitCode === 0) return null;
  return { result: "fail", reason, error: failureLines(run.output, deps.secrets) || `${what} exited with code ${run.exitCode}` };
}

/** @param {Context} ctx */
async function checkBuild(ctx) {
  const { build } = await ctx.deps.checksFor(ctx.task.file);
  return mustPass(ctx, build, { reason: "build_failed", what: "The build" });
}

/** @param {Context} ctx */
async function checkTests(ctx) {
  const { tests, suite } = await ctx.deps.checksFor(ctx.task.file);
  return mustPass(ctx, tests ?? suite, { reason: "tests_failed", what: "The tests" });
}

/**
 * Runs the issues' rules on the file before and after the fix. Issues seen to disappear are marked
 * verified (fenced). An issue the local rule never saw is left unmarked, and the pull request says so.
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkIssuesGone(ctx) {
  const { deps, task, commit, worktreeDir } = ctx;
  const issues = ctx.issues.map((issue) => ({ ...issue, rule: toBareRuleKey(issue.rule) }));
  const rules = [...new Set(issues.map((issue) => issue.rule))];
  const verdict = judge(issues, await deps.checkRules({ file: task.file, commit, worktreeDir, rules }));
  if (verdict.remaining.length > 0) {
    return { result: "fail", reason: "issue_still_present", error: clipLines(redact(verdict.remaining.join("\n"), deps.secrets)) };
  }
  if (verdict.unconfirmed.length > 0) await emit(ctx, "issues_unconfirmed", { issueKeys: verdict.unconfirmed });
  if (verdict.fixed.length === 0) return null;
  const recorded = await deps.markIssuesVerified({ taskId: task.id, ticket: task.ticket, issueKeys: verdict.fixed });
  return recorded ? null : FENCED;
}

/**
 * @param {Context} ctx
 * @returns {Promise<null>}
 */
async function scan(ctx) {
  ctx.pullRequest = await ctx.openDraft();
  await ctx.deps.scanPullRequest({ commit: ctx.commit, pullRequest: ctx.pullRequest });
  return null;
}

/**
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkGate({ deps, pullRequest }) {
  const gate = await deps.sonar.qualityGateStatus({ projectKey: deps.projectKey, pullRequest: pullRequest?.number });
  if (gate.status === "OK") return null;
  return { result: "fail", reason: "gate_failed", error: describeGate(gate) };
}

/**
 * SonarQube lists only what a pull request adds, so every open issue there is one too many.
 * @param {Context} ctx
 * @returns {Promise<VerifyResult|null>}
 */
async function checkNoNewIssues({ deps, pullRequest }) {
  const added = await deps.sonar.searchIssues({ projectKey: deps.projectKey, pullRequest: pullRequest?.number });
  if (added.length === 0) return null;
  const lines = added.map((issue) => `New issue: ${issue.rule} at line ${issue.line ?? "?"} of ${issue.component.slice(issue.component.indexOf(":") + 1)}: ${issue.message}`);
  return { result: "fail", reason: "gate_failed", error: clipLines(redact(lines.join("\n"), deps.secrets)) };
}

/**
 * @param {Context} ctx
 * @param {string} kind
 * @param {Record<string, any>} detail
 */
async function emit({ deps }, kind, detail) {
  await deps.recordEvent?.(kind, detail);
}

/** @typedef {Array<[string, (ctx: Context) => Promise<VerifyResult|null>]>} Steps */

/** Checks on this machine. Their answer for a commit never changes. */
const LOCAL_STEPS = /** @type {Steps} */ ([
  ["build", checkBuild],
  ["tests", checkTests],
  ["issues_gone", checkIssuesGone]
]);
const SONAR_STEPS = /** @type {Steps} */ ([
  ["analysis", scan],
  ["gate", checkGate],
  ["no_new_issues", checkNoNewIssues]
]);

/**
 * @param {Context} ctx
 * @param {Steps} steps
 * @returns {Promise<VerifyResult|null>}
 */
async function runSteps(ctx, steps) {
  for (const [name, check] of steps) {
    const outcome = await check(ctx);
    if (outcome) return outcome;
    await emit(ctx, "verify_step", { step: name, commit: ctx.commit });
  }
  return null;
}

/**
 * @param {Context} ctx
 * @returns {Promise<VerifyResult>}
 */
async function runChecks(ctx) {
  const { commit, deps } = ctx;
  if (!deps.passed?.has(commit)) {
    const failed = await runSteps(ctx, LOCAL_STEPS);
    if (failed) return failed;
    deps.passed?.add(commit);
  }
  return (await runSteps(ctx, SONAR_STEPS)) ?? { result: "pass" };
}

/**
 * @param {unknown} error
 * @returns {string|null} Why to try again later, or null when the error is not of that kind.
 */
function retryReason(error) {
  if (error instanceof SonarError) return "sonar_unavailable";
  return error instanceof RetryLater ? error.reason : null;
}

/**
 * Verifies one pushed fix. The worktree is removed afterwards, except after a retryable result
 * or an exception, because the caller will verify again.
 * @param {{ task: VerifyTask, issues: VerifyIssue[], commit: string, worktreeDir: string, openDraft: Context["openDraft"], deps: VerifierDeps }} args
 *   openDraft finds or opens the task's draft pull request, once the checks on this machine have passed.
 * @returns {Promise<VerifyResult>} Never throws for trouble with SonarQube or a full review queue: that is retryable.
 */
export async function verify({ task, issues, commit, worktreeDir, openDraft, deps }) {
  /** @type {Context} */
  const ctx = { task, issues: issues.filter((issue) => !issue.deferred), commit, worktreeDir, openDraft, deps, pullRequest: null };
  deps.log?.("verify start", { task: task.id, commit });
  let keepWorktree = true;
  try {
    const result = await runChecks(ctx);
    keepWorktree = result.result === "retryable";
    await emit(ctx, "verify_result", { ...result, commit });
    return result;
  } catch (error) {
    const reason = retryReason(error);
    if (!reason) throw error;
    const message = redact(error instanceof Error ? error.message : String(error), deps.secrets);
    deps.log?.("verify again later", { reason, error: message });
    await emit(ctx, "verify_retry", { reason, error: message, commit });
    return { result: "retryable", reason };
  } finally {
    if (!keepWorktree) await removeQuietly(deps, worktreeDir);
  }
}

/**
 * Cleanup must not hide the verdict, so a failure to remove the worktree is only logged.
 * @param {VerifierDeps} deps
 * @param {string} dir
 */
async function removeQuietly(deps, dir) {
  try {
    await deps.removeWorktree(dir);
  } catch (error) {
    deps.log?.("verifier cleanup failed", { error: redact(error instanceof Error ? error.message : String(error), deps.secrets) });
  }
}

/**
 * Runs the rules on the file as it was where the fix branched off, and as it is now. When the check
 * itself cannot run, no issue counts as confirmed; the build and SonarQube still judge the fix.
 * @param {{ repoDir: string, baseBranch: string, env: NodeJS.ProcessEnv, log?: VerifierDeps["log"] }} options
 * @returns {VerifierDeps["checkRules"]}
 */
function ruleChecker({ repoDir, baseBranch, env, log }) {
  return async ({ file, commit, worktreeDir, rules }) => {
    const base = (await runGit(["merge-base", baseRefOf(baseBranch), commit], { cwd: repoDir })).trim();
    const [before, after] = await Promise.all([base, commit].map((version) => runGit(["show", `${version}:${file}`], { cwd: repoDir })));
    try {
      return await runRuleCheck({ cwd: worktreeDir, file, before, after, rules }, { env });
    } catch (error) {
      log?.("rule check failed", { file, error: error instanceof Error ? error.message : String(error) });
      return {};
    }
  };
}

/**
 * Wires the real SonarQube client, scanner, commands and database calls.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, task: { id: string|number, job_id: string|number }, ticket: string|number, checksFor: VerifierDeps["checksFor"], env?: NodeJS.ProcessEnv, log?: VerifierDeps["log"] }} args
 * @returns {VerifierDeps}
 */
export function createVerifierDeps({ config, pool, task, ticket, checksFor, env = process.env, log }) {
  const sonar = createSonarClient(config.sonar);
  return {
    projectKey: config.sonar.targetProjectKey,
    sonar,
    env,
    checksFor,
    runCommand,
    checkRules: ruleChecker({ repoDir: path.resolve(config.targetRepoDir), baseBranch: config.github.baseBranch, env, log }),
    markIssuesVerified: (args) => markIssuesVerified(pool, args),
    scanPullRequest: createScanner({ config, sonar, env, log }).scanPullRequest,
    removeWorktree,
    recordEvent: (kind, detail) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: config.workerId, ticket, kind, detail }),
    log,
    secrets: [config.sonar.token, config.github.token, config.databaseUrl],
    passed: new Set()
  };
}
