// @ts-check
import { SonarError, createSonarClient, toBareRuleKey } from "../shared/sonar.js";
import { classifyIssues, exclusionsFrom, rankFiles } from "./planner.js";
import { loadRules, rulesForJob } from "./rules.js";

/**
 * What a shift would fix, before it starts. The app shows it and warns when nothing qualifies, using
 * the same rules as the Planner. It reads SonarQube only: no database, no checkout.
 */

/**
 * @typedef {Object} ShiftPreview
 * @property {boolean} analysed False: SonarQube has not scanned the repository yet, so nothing can be said; the server scans it when the shift starts.
 * @property {boolean} scansItself SonarQube's Automatic Analysis is on for the project, so it refuses the server's scans.
 * @property {number} found Open maintainability issues of low or medium severity.
 * @property {number} qualifying Issues Vigilante would fix.
 * @property {Array<{ file: string, issues: Array<{ key: string, rule: string, message: string, line: number }> }>} files The files they are in, in the order they would be fixed: one pull request each.
 * @property {Record<string, number>} unsafeByReason
 * @property {Array<{ rule: string, count: number }>} notAllowed Rules with the most issues that are switched off, most first.
 */

const TOP_RULES = 5;

/**
 * @param {string[]} rules
 * @returns {Map<string, number>}
 */
function countRules(rules) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const rule of rules) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  return counts;
}

/**
 * A repository that was never scanned has no project at SonarQube; the first scan creates it.
 * @template T
 * @param {Promise<T[]>} request
 * @returns {Promise<T[]>}
 */
async function noneWhenUnknown(request) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof SonarError && error.status === 404) return [];
    throw error;
  }
}

/**
 * @param {{ sonar: { hostUrl: string, token: string, organization: string, projectKey: string }, answers: unknown, fetch?: typeof fetch }} args
 *   answers holds the choices of the shift: allowedRules and excludedFiles.
 * @returns {Promise<ShiftPreview>}
 */
export async function previewShift({ sonar: { projectKey, ...connection }, answers, fetch }) {
  const sonar = createSonarClient({ ...connection, fetch });
  const [analyses, issues, scansItself, defaults] = await Promise.all([
    noneWhenUnknown(sonar.projectAnalyses({ projectKey })),
    noneWhenUnknown(sonar.searchIssues({ projectKey, impactSoftwareQualities: ["MAINTAINABILITY"], impactSeverities: ["LOW", "MEDIUM"], resolved: false })),
    sonar.scansItself(projectKey),
    loadRules()
  ]);
  const rules = rulesForJob(defaults, answers);
  const { safe, unsafeByReason } = classifyIssues(issues, { rules, projectKey, filesWithTests: new Set(), exclusions: exclusionsFrom(answers) });
  const switchedOff = issues.map((issue) => toBareRuleKey(issue.rule)).filter((rule) => !rules.allow.includes(rule) && !rules.deny.includes(rule));
  return {
    analysed: analyses.length > 0,
    scansItself,
    found: issues.length,
    qualifying: safe.length,
    files: rankFiles(safe).map(({ file, issues: found }) => ({
      file,
      issues: found.map(({ key, rule, message, line }) => ({ key, rule: toBareRuleKey(rule), message, line: line ?? 0 }))
    })),
    unsafeByReason,
    notAllowed: [...countRules(switchedOff)]
      .map(([rule, count]) => ({ rule, count }))
      .sort((a, b) => b.count - a.count || (a.rule < b.rule ? -1 : 1))
      .slice(0, TOP_RULES)
  };
}
