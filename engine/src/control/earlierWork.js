// @ts-check
import { listFinishedFixes } from "../shared/db.js";

/**
 * What earlier shifts left on GitHub, so a new plan does not repeat it: a file whose pull request
 * still waits for a review, and issues whose fix a person closed without merging.
 * @param {{ db: import("../shared/db.js").Queryable, github: Pick<ReturnType<typeof import("../shared/github.js").createGithub>, "listOurPrs">, repo: string }} args
 * @returns {Promise<import("./planner.js").EarlierWork>}
 */
export async function findEarlierWork({ db, github, repo }) {
  const fixes = await listFinishedFixes(db, repo);
  const states = new Map(fixes.length === 0 ? [] : (await github.listOurPrs(repo)).map((pr) => [pr.url, pr.state]));
  return {
    openPrFiles: new Set(fixes.filter((fix) => states.get(fix.pr_url) === "OPEN").map((fix) => fix.file)),
    rejectedIssues: new Set(fixes.filter((fix) => states.get(fix.pr_url) === "CLOSED").flatMap((fix) => fix.issue_keys))
  };
}
