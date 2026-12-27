// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRepoChecks } from "../src/worker/repoChecks.js";
import { withFiles } from "./support/tempRepo.js";

const TESTED = {
  "package.json": { scripts: { build: "tsc", test: "vitest run" } },
  "tsconfig.json": {},
  "src/a.ts": "",
  "src/a.test.ts": 'import "./a";',
  "src/b.ts": ""
};

/**
 * @param {string} repoDir
 * @param {{ failing?: string[], commit?: () => string, cacheFile?: string }} [options] failing: commands that fail before any fix.
 */
function checks(repoDir, { failing = [], commit = () => "c1", cacheFile } = {}) {
  /** @type {string[]} */
  const ran = [];
  const made = createRepoChecks({
    repoDir,
    run: async (command) => {
      ran.push(command);
      return { exitCode: failing.includes(command) ? 1 : 0, timedOut: false, output: "" };
    },
    headCommit: async () => commit(),
    cacheFile
  });
  return { ...made, ran };
}

describe("worker/repoChecks", () => {
  it("uses the build and the file's own tests when both pass before the fix", () =>
    withFiles(TESTED, async (dir) => {
      assert.deepEqual(await checks(dir).checksFor("src/a.ts"), {
        build: "npm run build", tests: "npx vitest run src/a.test.ts", suite: null, tested: true, notes: [], blocked: null
      });
    }));

  it("uses the rest of the suite for a file no test covers, and says it is untested", () =>
    withFiles(TESTED, async (dir) => {
      const result = await checks(dir).checksFor("src/b.ts");
      assert.deepEqual([result.tests, result.suite, result.tested, result.blocked], [null, "npm test", false, null]);
    }));

  it("does not use a check that fails without the fix, and says so", () =>
    withFiles(TESTED, async (dir) => {
      const result = await checks(dir, { failing: ["npm run build", "npx vitest run src/a.test.ts", "npm test"] }).checksFor("src/a.ts");
      assert.deepEqual([result.build, result.tests, result.suite, result.tested], ["npx tsc --noEmit -p tsconfig.json", null, null, false]);
      assert.equal(result.notes.length, 1);
      assert.match(result.notes[0], /tests of this file already fail without this change/);
    }));

  it("blocks an untested file when nothing at all can vouch for it", () =>
    withFiles(TESTED, async (dir) => {
      const failing = ["npm run build", "npx tsc --noEmit -p tsconfig.json"];
      assert.equal((await checks(dir, { failing }).checksFor("src/b.ts")).blocked, "no_passing_build");
      assert.equal((await checks(dir, { failing }).checksFor("src/a.ts")).blocked, null, "its tests vouch for it");
    }));

  it("checks the syntax of plain JavaScript in a package without a build", () =>
    withFiles({ "package.json": {}, "lib/a.js": "" }, async (dir) => {
      assert.equal((await checks(dir).checksFor("lib/a.js")).build, "node --check lib/a.js");
    }));

  it("runs each command once per commit, also after a restart", () =>
    withFiles(TESTED, async (dir) => {
      const cacheFile = path.join(dir, "state", "baseline.json");
      let commit = "c1";
      const first = checks(dir, { cacheFile, commit: () => commit });
      await first.checksFor("src/a.ts");
      await first.checksFor("src/a.ts");
      assert.equal(first.ran.length, 2);

      const restarted = checks(dir, { cacheFile, commit: () => commit });
      await restarted.checksFor("src/a.ts");
      assert.equal(restarted.ran.length, 0);
      commit = "c2";
      await restarted.checksFor("src/a.ts");
      assert.equal(restarted.ran.length, 2, "a new commit is checked again");
    }));
});
