// @ts-check
import { isSupportedLanguage, toBareRuleKey } from "../shared/sonar.js";

/**
 * The four "safe issue" checks of docs/ARCHITECTURE.md section 3.
 */

/**
 * @typedef {Object} Rules
 * @property {readonly string[]} allow Bare rule keys that may be fixed.
 * @property {readonly string[]} [allowSecondaryReliability] Bare rule keys allowed when SonarQube adds a non-HIGH RELIABILITY tag alongside MAINTAINABILITY.
 * @property {boolean} [allowUntested] Whether files without tests may be fixed. Their pull request is labelled untested.
 * @property {readonly string[]} deny Bare rule keys that never are.
 * @property {Readonly<Record<string, readonly string[]>>} needsHuman Rule key -> words in the message that make the fix unsafe.
 */

/**
 * @typedef {Object} SafetyContext
 * @property {Rules} rules
 * @property {boolean} testsExist Whether the issue's file has tests.
 * @property {boolean} excluded Whether the developer excluded the issue at pre-scan.
 */

/**
 * @typedef {{ safe: true } | { safe: false, reason: string }} SafetyVerdict
 */

export const SAFE_SEVERITIES = Object.freeze(["LOW", "MEDIUM"]);
export const SAFE_QUALITY = "MAINTAINABILITY";

export const UNSAFE_REASONS = Object.freeze({
  language: "language",
  ruleDenied: "rule_denied",
  unsafeRule: "unsafe_rule",
  ruleNotAllowed: "rule_not_allowed",
  impactQuality: "impact_quality",
  impactSeverity: "impact_severity",
  noTests: "no_tests",
  excluded: "excluded",
  openPr: "open_pr",
  rejectedBefore: "rejected_before"
});

/**
 * @param {string} reason
 * @returns {{ safe: false, reason: string }}
 */
function unsafe(reason) {
  return { safe: false, reason };
}

/**
 * @param {import("../shared/sonar.js").SonarIssue} issue
 * @param {Rules} rules
 * @returns {string|null} A reason when the rule or message rules the issue out.
 */
function ruleProblem(issue, rules) {
  if (!isSupportedLanguage(issue.rule)) return UNSAFE_REASONS.language;
  const rule = toBareRuleKey(issue.rule);
  if (rules.deny.includes(rule)) return UNSAFE_REASONS.ruleDenied;
  const dangerousWords = rules.needsHuman[rule] ?? [];
  if (dangerousWords.some((word) => issue.message.includes(word))) return UNSAFE_REASONS.unsafeRule;
  if (!rules.allow.includes(rule)) return UNSAFE_REASONS.ruleNotAllowed;
  return null;
}

/**
 * @param {import("../shared/sonar.js").SonarIssue} issue
 * @param {Rules} rules
 * @returns {string|null} A reason when the impacts are not maintainability-only with low or medium severity.
 */
function impactProblem(issue, rules) {
  const impacts = issue.impacts ?? [];
  if (impacts.length === 0) {
    return UNSAFE_REASONS.impactQuality;
  }
  const hasMaintainability = impacts.some((impact) => impact.softwareQuality === SAFE_QUALITY);
  if (!hasMaintainability) {
    return UNSAFE_REASONS.impactQuality;
  }
  const rule = toBareRuleKey(issue.rule);
  const allowSecondaryReliability = Boolean(rules.allowSecondaryReliability?.includes(rule));
  const allowedQualities = allowSecondaryReliability ? [SAFE_QUALITY, "RELIABILITY"] : [SAFE_QUALITY];
  if (impacts.some((impact) => !allowedQualities.includes(impact.softwareQuality))) {
    return UNSAFE_REASONS.impactQuality;
  }
  if (impacts.some((impact) => !SAFE_SEVERITIES.includes(impact.severity))) {
    return UNSAFE_REASONS.impactSeverity;
  }
  return null;
}

/**
 * Decides whether an issue may be handed to the Executor. Checks run in the order of the
 * design doc and the first failure names the reason.
 * @param {import("../shared/sonar.js").SonarIssue} issue
 * @param {SafetyContext} context
 * @returns {SafetyVerdict}
 */
export function isSafe(issue, { rules, testsExist, excluded }) {
  const problem = ruleProblem(issue, rules) ?? impactProblem(issue, rules);
  if (problem !== null) return unsafe(problem);
  if (!testsExist && !rules.allowUntested) return unsafe(UNSAFE_REASONS.noTests);
  if (excluded) return unsafe(UNSAFE_REASONS.excluded);
  return { safe: true };
}
