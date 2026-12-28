// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { createTargetRepo } from "../src/worker/targetRepo.js";
import { commitAll, withFiles, writeFiles } from "./support/tempRepo.js";

const FILES = {
  "origin/package.json": { scripts: { test: "node --test" } },
  "origin/lib/a.js": "module.exports = 1;\n",
  "origin/lib/a.test.js": 'const a = require("./a.js");\nrequire("node:assert").equal(a, 1);\n'
};

// With NODE_TEST_CONTEXT, which this test process has, a nested `node --test` always exits with 0.
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;

/** @param {string} dir @param {boolean} managedCheckout */
const configFor = (dir, managedCheckout) =>
  /** @type {any} */ ({ targetRepoDir: path.join(dir, "work", "repo"), managedCheckout, github: { targetRepo: "me/app", baseBranch: "main", token: "" } });

describe("worker/targetRepo", () => {
  it("clones a connected repository, follows it, and really runs its checks", () =>
    withFiles(FILES, async (dir) => {
      const origin = path.join(dir, "origin");
      await commitAll(origin, "one");
      const repo = createTargetRepo({ config: configFor(dir, true), env, remoteUrl: origin });
      await repo.update();
      await repo.install();
      const checks = await repo.checksFor("lib/a.js");
      assert.deepEqual([checks.build, checks.tests, checks.tested, checks.blocked], ["node --check lib/a.js", "node --test lib/a.test.js", true, null]);
      assert.ok(existsSync(path.join(dir, "work", "baseline.json")));

      await writeFiles(origin, { "lib/a.js": "module.exports = 2;\n" });
      await commitAll(origin, "breaks its own test");
      await repo.update();
      const broken = await repo.checksFor("lib/a.js");
      assert.deepEqual([broken.tests, broken.tested], [null, false]);
    }));

  it("only reads a folder the user keeps", () =>
    withFiles({ ...FILES, "work/repo/package.json": {}, "work/repo/lib/a.js": "" }, async (dir) => {
      const repo = createTargetRepo({ config: configFor(dir, false), env, remoteUrl: path.join(dir, "origin") });
      await repo.update();
      await repo.install();
      assert.ok(!existsSync(path.join(dir, "work", "repo", ".git")));
    }));
});
