// @ts-check

/** Test support, not a test: a checkout that needs no git, no npm and no real repository. */

/** @type {import("../../src/worker/repoChecks.js").FileChecks} */
export const CHECKS = { build: null, tests: "npx mocha test/map.js", suite: null, tested: true, notes: [], blocked: null };

/** @type {import("../../src/worker/repoChecks.js").FileChecks} */
export const BLOCKED = { build: null, tests: null, suite: null, tested: false, notes: [], blocked: "no_passing_build" };

/**
 * @param {(file: string) => import("../../src/worker/repoChecks.js").FileChecks} [checksFor]
 * @returns {import("../../src/worker/targetRepo.js").TargetRepo}
 */
export function fakeTargetRepo(checksFor = () => CHECKS) {
  return { update: async () => {}, install: async () => {}, checksFor: async (file) => checksFor(file) };
}
