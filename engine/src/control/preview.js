// @ts-check
import { createSonarClient, toBareRuleKey } from "../shared/sonar.js";
import { classifyIssues, componentPath, exclusionsFrom } from "./planner.js";
import { loadRules, rulesForJob } from "./rules.js";

/**
 * What a shift would fix, before it starts. The app shows it and warns when nothing qualifies, using
 * the same rules as the Planner. It reads SonarQube only: no database, no checkout.
 */

/**
 * @typedef {Object} ShiftPreview
 * @property {boolean} analysed False: SonarQube has not scanned the repository yet, so nothing can be said; the server scans it when the shift starts.
 * @property {number} found Open maintainability issues of low or medium severity.
 * @property {number} qualifying Issues Vigilante would fix.
 * @property {number} files Files they are in, so the number of pull requests.
 * @property {Record<string, number>} unsafeByReason
 * @property {Record<string, number>} byRule Qualifying issues per bare rule key.
 * @property {Array<{ rule: string, count: number }>} notAllowed Rules with the most issues that are switched off, most first.
 */

const TOP_RULES = 5;

/**
 * @param {string[]} rules
 * @returns {Record<string, number>}
 */
function countRules(rules) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const rule of rules) counts[rule] = (counts[rule] ?? 0) + 1;
  return counts;
}

/**
 * @param {{ sonar: { hostUrl: string, token: string, organization: string, projectKey: string }, answers: unknown, fetch?: typeof fetch }} args
 *   answers holds the choices of the shift: allowedRules and excludedFiles.
 * @returns {Promise<ShiftPreview>}
 */
export async function previewShift({ sonar: { projectKey, ...connection }, answers, fetch }) {
  const sonar = createSonarClient({ ...connection, fetch });
  const [analyses, issues, defaults] = await Promise.all([
    sonar.projectAnalyses({ projectKey }),
    sonar.searchIssues({ projectKey, impactSoftwareQualities: ["MAINTAINABILITY"], impactSeverities: ["LOW", "MEDIUM"], resolved: false }),
    loadRules()
  ]);
  const rules = rulesForJob(defaults, answers);
  const { safe, unsafeByReason } = classifyIssues(issues, { rules, projectKey, filesWithTests: new Set(), exclusions: exclusionsFrom(answers) });
  const switchedOff = issues.map((issue) => toBareRuleKey(issue.rule)).filter((rule) => !rules.allow.includes(rule) && !rules.deny.includes(rule));
  return {
    analysed: analyses.length > 0,
    found: issues.length,
    qualifying: safe.length,
    files: new Set(safe.map(({ issue }) => componentPath(issue.component, projectKey))).size,
    unsafeByReason,
    byRule: countRules(safe.map(({ issue }) => toBareRuleKey(issue.rule))),
    notAllowed: Object.entries(countRules(switchedOff))
      .map(([rule, count]) => ({ rule, count }))
      .sort((a, b) => b.count - a.count || (a.rule < b.rule ? -1 : 1))
      .slice(0, TOP_RULES)
  };
}
