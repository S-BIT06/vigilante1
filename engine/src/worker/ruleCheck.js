// @ts-check
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { strippedEnv } from "./command.js";

/**
 * Checks on the worker itself that a fix removed the issues it was made for.
 *
 * SonarQube Cloud cannot answer that for a pull request: its analysis of one lists only issues the
 * change adds, and says nothing about old issues it fixed. So the same rules are run here, on the
 * file before and after the fix.
 */

const CLI = fileURLToPath(new URL("./ruleCheckCli.js", import.meta.url));
export const RULE_CHECK_TIMEOUT_MS = 5 * 60_000;
/** SonarQube and the local rule may point at slightly different lines of one statement. */
export const LINE_WINDOW = 3;

/**
 * @typedef {Object} CheckedIssue
 * @property {string} issue_key
 * @property {string} rule Bare rule key.
 * @property {number} line Line in the file before the fix.
 */

/**
 * @typedef {Object} IssueVerdict
 * @property {string[]} fixed Issue keys whose rule reported them before and does not any more.
 * @property {string[]} unconfirmed Issue keys the local rules could not see even before the fix.
 * @property {string[]} remaining One sentence per rule that still reports too much.
 */

/**
 * Compares the reports. Lines move when a fix adds or removes some, so an issue counts as fixed when
 * its rule reports that many fewer places, not when its old line is quiet.
 * @param {CheckedIssue[]} issues The issues the fix was made for.
 * @param {import("./ruleCheckCli.js").RuleReports} reports
 * @returns {IssueVerdict}
 */
export function judge(issues, reports) {
  /** @type {IssueVerdict} */
  const verdict = { fixed: [], unconfirmed: [], remaining: [] };
  for (const rule of new Set(issues.map((issue) => issue.rule))) {
    const own = issues.filter((issue) => issue.rule === rule);
    const report = reports[rule];
    const seen = own.filter((issue) => report?.before.some((line) => Math.abs(line - issue.line) <= LINE_WINDOW));
    verdict.unconfirmed.push(...own.filter((issue) => !seen.includes(issue)).map((issue) => issue.issue_key));
    if (!report || seen.length === 0) continue;
    // Two issues can sit in one window; the rule never reports fewer places than it did.
    const expected = Math.min(seen.length, report.before.length);
    if (report.after.length <= report.before.length - expected) {
      verdict.fixed.push(...seen.map((issue) => issue.issue_key));
    } else {
      verdict.remaining.push(`Rule ${rule} is still reported at line ${report.after.join(", ")}: ${report.before.length} before the fix, ${report.after.length} after, expected at most ${report.before.length - expected}`);
    }
  }
  return verdict;
}

/**
 * @param {import("./ruleCheckCli.js").RuleCheckInput} input
 * @param {{ env: NodeJS.ProcessEnv, timeoutMs?: number }} options
 * @returns {Promise<import("./ruleCheckCli.js").RuleReports>}
 * @throws {Error} When the file cannot be checked, for example because it does not parse.
 */
export function runRuleCheck(input, { env, timeoutMs = RULE_CHECK_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI], { env: strippedEnv(env), timeout: timeoutMs, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`The rule check failed: ${err.trim().slice(0, 500) || "it took too long"}`));
      resolve(JSON.parse(out));
    });
    // A child that dies early closes its input; "close" reports why.
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}
