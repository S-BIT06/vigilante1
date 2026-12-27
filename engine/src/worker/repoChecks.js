// @ts-check
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { detectRunner, inPackage, isFile, packageOf, shellWord, testPlanFor } from "../control/testMap.js";

/**
 * Works out how to prove that a fix broke nothing, in any JavaScript or TypeScript repository: which
 * build and which tests to run for one file.
 *
 * A command only proves something when it passes before the fix, so each one is tried on the untouched
 * checkout first. A build or test that already fails there is not used, and the pull request says so.
 * The answers are remembered per base commit, on disk, so a restarted worker does not build again.
 */

/**
 * @typedef {Object} FileChecks
 * @property {string|null} build Command that must still pass, or null when there is none.
 * @property {string|null} tests Tests that cover the file, or null.
 * @property {string|null} suite The repository's other tests, run when none covers the file. Null when there are none that pass.
 * @property {boolean} tested Whether a test covers the file.
 * @property {string[]} notes What a reviewer should know, one sentence each.
 * @property {string|null} blocked Why the file cannot be fixed safely, or null.
 */

export const BLOCKED_BUILD = "no_passing_build";

/**
 * @typedef {Object} RepoChecksOptions
 * @property {string} repoDir The untouched checkout.
 * @property {(command: string, cwd: string) => Promise<import("./command.js").CommandRun>} run
 * @property {() => Promise<string>} headCommit Commit of the checkout.
 * @property {string} [cacheFile] Where results are remembered. Omitted: in memory only.
 * @property {(message: string, fields?: Record<string, any>) => void} [log]
 */

/**
 * Build commands of a package, best first: its own build, its own type check, then the compiler.
 * @param {string} repoDir
 * @param {import("../control/testMap.js").Package} pkg
 * @returns {Promise<string[]>}
 */
async function buildCandidates(repoDir, { dir, json }) {
  const scripts = json.scripts ?? {};
  const candidates = ["build", "typecheck", "type-check"].filter((name) => scripts[name]).map((name) => `npm run ${name}`);
  if (await isFile(path.join(repoDir, dir, "tsconfig.json"))) candidates.push("npx tsc --noEmit -p tsconfig.json");
  return candidates.map((command) => inPackage(dir, command));
}

/**
 * @param {string} file
 * @returns {string|null} Node's own syntax check, for plain JavaScript in a package without a build.
 */
function syntaxCheck(file) {
  return /\.[cm]?js$/.test(file) ? `node --check ${shellWord(file)}` : null;
}

/**
 * @param {RepoChecksOptions} options
 */
export function createRepoChecks({ repoDir, run, headCommit, cacheFile, log }) {
  /** @type {{ commit: string, passes: Record<string, boolean> }|null} */
  let cache = null;

  /** @returns {Promise<{ commit: string, passes: Record<string, boolean> }>} Results for the checkout's current commit. */
  async function current() {
    const commit = await headCommit();
    if (cache?.commit === commit) return cache;
    const saved = cacheFile ? await readFile(cacheFile, "utf8").then(JSON.parse).catch(() => null) : null;
    cache = saved?.commit === commit && saved.passes ? saved : { commit, passes: {} };
    return /** @type {{ commit: string, passes: Record<string, boolean> }} */ (cache);
  }

  /** @param {{ commit: string, passes: Record<string, boolean> }} results */
  async function save(results) {
    if (!cacheFile) return;
    await mkdir(path.dirname(cacheFile), { recursive: true });
    // Written beside it and moved, so a crash never leaves half a file.
    await writeFile(`${cacheFile}.tmp`, JSON.stringify(results));
    await rename(`${cacheFile}.tmp`, cacheFile);
  }

  /**
   * @param {string} command
   * @returns {Promise<boolean>} Whether the command passes on the untouched checkout.
   */
  async function passesBefore(command) {
    const results = await current();
    if (command in results.passes) return results.passes[command];
    const outcome = await run(command, repoDir);
    const passes = outcome.exitCode === 0 && !outcome.timedOut;
    log?.("baseline", { command, passes, exitCode: outcome.exitCode, timedOut: outcome.timedOut });
    results.passes[command] = passes;
    await save(results);
    return passes;
  }

  /**
   * @param {string[]} commands
   * @returns {Promise<string|null>} The first one that passes.
   */
  async function firstPassing(commands) {
    for (const command of commands) {
      if (await passesBefore(command)) return command;
    }
    return null;
  }

  /**
   * @param {string} file Relative to the repo root.
   * @returns {Promise<FileChecks>}
   */
  async function checksFor(file) {
    const pkg = await packageOf(repoDir, file);
    const candidates = pkg ? await buildCandidates(repoDir, pkg) : [];
    const syntax = syntaxCheck(file);
    const build = (await firstPassing(candidates)) ?? (candidates.length === 0 && syntax ? await firstPassing([syntax]) : null);
    const plan = await testPlanFor({ repoDir, file });
    const testsPass = plan.exists && (await passesBefore(/** @type {string} */ (plan.command)));

    /** @type {string[]} */
    const notes = [];
    if (candidates.length > 0 && !build) notes.push("The repository's build already fails without this change, so it was not used as a check.");
    if (plan.exists && !testsPass) notes.push("The tests of this file already fail without this change, so they were not used as a check.");
    if (testsPass) return { build, tests: /** @type {string} */ (plan.command), suite: null, tested: true, notes, blocked: null };

    // Nothing covers the file: the build has to vouch for it, and the other tests help where they pass.
    const hasSuite = pkg !== null && detectRunner(pkg.json) !== null && Boolean(pkg.json.scripts?.test);
    const suite = hasSuite && pkg ? await firstPassing([inPackage(pkg.dir, "npm test")]) : null;
    return { build, tests: null, suite, tested: false, notes, blocked: build ? null : BLOCKED_BUILD };
  }

  return { checksFor };
}
