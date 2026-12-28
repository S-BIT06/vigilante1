// @ts-check
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fencedUpdate, recordEvent } from "../shared/db.js";
import { createGithub, labelFor } from "../shared/github.js";
import { trimTrailingSlashes } from "../shared/sonar.js";
import { RetryLater } from "../shared/retryLater.js";
import { runGit } from "./git.js";
import { baseRefOf } from "./worktree.js";

/**
 * The pull request of one task (docs/ARCHITECTURE.md sections 6 and 10). It opens as a draft as soon
 * as the fix is pushed, because SonarQube Cloud's Free plan checks only pull requests, and it stays a
 * draft: when every check has passed its text says so, and when a fix fails for good it is closed.
 *
 * The PR label is the key: after a takeover the same task never gets a second PR. A PR on another
 * branch than the task's is left over from an earlier ticket and is closed.
 */

/**
 * @typedef {import("../shared/github.js").PullRequest} PullRequest
 */

/**
 * @typedef {Object} OpenPrTask
 * @property {string|number} id
 * @property {string|number} job_id
 * @property {string|number} ticket
 * @property {string} file
 */

/**
 * @typedef {Object} OpenPrIssue
 * @property {string} issue_key
 * @property {string} rule
 * @property {string} rule_name
 * @property {number} line
 * @property {boolean} [deferred]
 * @property {boolean} [verified_fixed] Whether the rule was seen to stop reporting the issue.
 */

/**
 * @typedef {Object} OpenPrDeps
 * @property {string} repo The connected repository, "owner/name".
 * @property {string} sonarHostUrl
 * @property {string} projectKey
 * @property {string} workerId
 * @property {number} maxOpenPrs Vigilante pull requests that may wait for a review at once.
 * @property {Pick<ReturnType<typeof createGithub>, "listPrsByLabel" | "countOpenPrs" | "createDraftPr" | "updatePr" | "closePr">} github
 * @property {(args: { commit: string, file: string }) => Promise<{ added: number, deleted: number }>} diffStat
 * @property {(args: { taskId: string|number, ticket: string|number, fields: import("../shared/db.js").TaskFields }) => Promise<boolean>} fencedUpdate
 * @property {(kind: string, detail: Record<string, any>) => Promise<void>} recordEvent
 * @property {() => Promise<string>} readTemplate
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * @typedef {{ result: "opened" | "reused", pr: { number: number, url: string }, closed: number[] }
 *   | { result: "fenced" }} OpenPrResult
 * "fenced": the ticket is stale. The PR exists, but nothing was written to the task.
 */

export const DEFAULT_BODY_TEMPLATE_PATH = fileURLToPath(new URL("../../prompts/pr-body.md", import.meta.url));

/**
 * @param {OpenPrDeps} deps
 * @param {OpenPrIssue} issue
 * @returns {string} One bullet of the PR body, with a link to the issue in SonarQube.
 */
function issueLine(deps, issue) {
  const host = trimTrailingSlashes(deps.sonarHostUrl);
  const link = `${host}/project/issues?id=${encodeURIComponent(deps.projectKey)}&open=${encodeURIComponent(issue.issue_key)}`;
  return `- ${issue.rule} ${issue.rule_name} (line ${issue.line}) — ${link}`;
}

/**
 * @param {OpenPrIssue[]} issues
 * @returns {string} What is known about the issues being gone.
 */
function issuesCheck(issues) {
  const open = issues.filter((issue) => !issue.verified_fixed).length;
  const fixed = issues.length - open;
  const confirmed = `- Issues: ${fixed} of ${issues.length} confirmed gone by running the same rule before and after`;
  if (open === 0) return `${confirmed} ✅`;
  return `${confirmed}. The other ${open} could not be confirmed here; SonarQube will show them after the merge ⚠️`;
}

/**
 * @param {import("./repoChecks.js").FileChecks} checks
 * @returns {string}
 */
function testsCheck({ tests, suite }) {
  if (tests) return `- Tests of this file: \`${tests}\` passed ✅`;
  if (suite) return "- Tests: none cover this file. The rest of the test suite passed ⚠️";
  return "- Tests: none cover this file ⚠️";
}

/**
 * @param {import("./repoChecks.js").FileChecks} checks
 * @param {OpenPrIssue[]} issues
 * @returns {string} One bullet per check.
 */
function checkLines(checks, issues) {
  return [
    checks.build ? `- Build: \`${checks.build}\` passed ✅` : "- Build: none to run",
    testsCheck(checks),
    "- SonarQube: quality gate passed, no new issues ✅",
    issuesCheck(issues),
    ...checks.notes.map((note) => `- ${note}`)
  ].join("\n");
}

const UNTESTED = "> [!WARNING]\n> **Untested change.** No test covered this file, so read the change closely before you merge it.";
const TESTED = "**Risk:** low. One file, a rule from your allowed list. Please review before merging.";
const PENDING = "- Still running. This pull request is not ready for a review yet.";

/**
 * Fills the PR body template in one pass, so a value holding a placeholder is not expanded.
 * @param {{ template: string, deps: OpenPrDeps, task: OpenPrTask, issues: OpenPrIssue[], attempt: number, stat: { added: number, deleted: number }, checks: import("./repoChecks.js").FileChecks|null }} args
 *   checks is null while they are running.
 * @returns {string}
 */
export function renderPrBody({ template, deps, task, issues, attempt, stat, checks }) {
  const own = issues.filter((issue) => !issue.deferred);
  const review = checks?.tested ? TESTED : UNTESTED;
  /** @type {Record<string, string>} */
  const values = {
    file: task.file,
    issues: own.map((issue) => issueLine(deps, issue)).join("\n"),
    summary: `${task.file}: +${stat.added} −${stat.deleted} lines`,
    checks: checks ? checkLines(checks, own) : PENDING,
    review: checks ? review : "",
    attempts: String(attempt),
    worker: deps.workerId,
    ticket: String(task.ticket)
  };
  return template.replaceAll(/\{(file|issues|summary|checks|review|attempts|worker|ticket)\}/g, (_match, key) => values[key]);
}

/**
 * @typedef {Object} PrArgs
 * @property {OpenPrTask} task
 * @property {OpenPrIssue[]} issues
 * @property {string} branch
 * @property {string} commit
 * @property {number} attempt
 * @property {OpenPrDeps} deps
 */

/**
 * @param {PrArgs} args
 * @param {import("./repoChecks.js").FileChecks|null} checks
 * @returns {Promise<string>}
 */
async function bodyFor({ task, issues, commit, attempt, deps }, checks) {
  const [template, stat] = await Promise.all([deps.readTemplate(), deps.diffStat({ commit, file: task.file })]);
  return renderPrBody({ template, deps, task, issues, attempt, stat, checks });
}

/**
 * Closes PRs of the task that are not the one on its branch, and records one event.
 * @param {OpenPrDeps} deps
 * @param {OpenPrTask} task
 * @param {PullRequest} keep
 * @param {PullRequest[]} others
 * @returns {Promise<number[]>} Numbers of the closed PRs.
 */
async function closeOthers(deps, task, keep, others) {
  if (others.length === 0) return [];
  for (const pr of others) {
    await deps.github.closePr({
      repo: deps.repo,
      number: pr.number,
      comment: `Closing as a duplicate of #${keep.number}, which belongs to a newer ticket of the same task.`
    });
  }
  const closed = others.map((pr) => pr.number);
  await deps.recordEvent("duplicate_pr", { kept: keep.number, closed });
  deps.log?.("duplicate PRs closed", { task: task.id, kept: keep.number, closed });
  return closed;
}

/**
 * Makes sure the task has exactly one open PR, on its own branch.
 * @param {PrArgs} args
 * @returns {Promise<{ pr: PullRequest, created: boolean, closed: number[] }>}
 * @throws {RetryLater} When a new PR would be one more than may be open.
 */
export async function ensureDraftPr(args) {
  const { task, branch, deps } = args;
  const label = labelFor(String(task.id));
  const existing = await deps.github.listPrsByLabel({ repo: deps.repo, label });
  const own = existing.find((candidate) => candidate.headRefName === branch);
  // One that replaces a PR of the same task adds none.
  if (existing.length === 0 && (await deps.github.countOpenPrs(deps.repo)) >= deps.maxOpenPrs) {
    throw new RetryLater("pr_limit", `${deps.maxOpenPrs} pull requests are waiting for a review already`);
  }
  const pr =
    own ??
    (await deps.github.createDraftPr({
      repo: deps.repo,
      head: branch,
      title: `Fix SonarQube issues in ${task.file}`,
      body: await bodyFor(args, null),
      label
    }));
  const closed = await closeOthers(deps, task, pr, existing.filter((candidate) => candidate.number !== pr.number));
  return { pr, created: !own, closed };
}

/**
 * Writes the results of the checks into the PR of a verified task, and records it on the task row.
 * @param {PrArgs & { checks: import("./repoChecks.js").FileChecks }} args
 * @returns {Promise<OpenPrResult>}
 */
export async function completePr(args) {
  const { task, deps, checks } = args;
  const { pr, created, closed } = await ensureDraftPr(args);
  await deps.github.updatePr({ repo: deps.repo, number: pr.number, body: await bodyFor(args, checks), untested: !checks.tested });
  const saved = await deps.fencedUpdate({
    taskId: task.id,
    ticket: task.ticket,
    fields: { pr_url: pr.url, step: "pr_open", status: "done", tested: checks.tested }
  });
  if (!saved) return { result: "fenced" };
  return { result: created ? "opened" : "reused", pr: { number: pr.number, url: pr.url }, closed };
}

/**
 * Closes whatever PR a task has open, because its fix did not pass or the shift ended first.
 * @param {{ taskId: string|number, comment: string, deps: Pick<OpenPrDeps, "github"|"repo"> }} args
 * @returns {Promise<number[]>} Numbers of the closed PRs.
 */
export async function closeTaskPrs({ taskId, comment, deps }) {
  const open = await deps.github.listPrsByLabel({ repo: deps.repo, label: labelFor(String(taskId)) });
  for (const pr of open) await deps.github.closePr({ repo: deps.repo, number: pr.number, comment });
  return open.map((pr) => pr.number);
}

/**
 * @param {string} numstat Output of `git diff --numstat`: "added<TAB>deleted<TAB>path" per line.
 * @returns {{ added: number, deleted: number }} Binary files count as 0.
 */
export function parseNumstat(numstat) {
  let added = 0;
  let deleted = 0;
  for (const line of numstat.split("\n")) {
    const [a, d] = line.split("\t");
    added += Number(a) || 0;
    deleted += Number(d) || 0;
  }
  return { added, deleted };
}

/**
 * Wires the real GitHub client, git and database calls.
 * @param {{ config: import("../shared/config.js").Config, pool: import("../shared/db.js").Queryable, task: Pick<OpenPrTask, "id"|"job_id">, ticket: string|number, repoDir?: string, github?: OpenPrDeps["github"], log?: OpenPrDeps["log"] }} args
 * @returns {OpenPrDeps}
 */
export function createOpenPrDeps({ config, pool, task, ticket, repoDir = config.targetRepoDir, github, log }) {
  const resolvedRepo = path.resolve(repoDir);
  return {
    repo: config.github.targetRepo,
    sonarHostUrl: config.sonar.hostUrl,
    projectKey: config.sonar.targetProjectKey,
    workerId: config.workerId,
    maxOpenPrs: config.github.maxOpenPrs,
    github: github ?? createGithub({ ...config.github, repo: config.github.targetRepo }),
    diffStat: async ({ commit, file }) =>
      parseNumstat(await runGit(["diff", "--numstat", `${baseRefOf(config.github.baseBranch)}...${commit}`, "--", file], { cwd: resolvedRepo })),
    fencedUpdate: (args) => fencedUpdate(pool, args),
    recordEvent: (kind, detail) => recordEvent(pool, { jobId: task.job_id, taskId: task.id, worker: config.workerId, ticket, kind, detail }),
    readTemplate: () => readFile(DEFAULT_BODY_TEMPLATE_PATH, "utf8"),
    log
  };
}
