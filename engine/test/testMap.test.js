// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectRunner, packageOf, testPlanFor } from "../src/control/testMap.js";
import { withFiles } from "./support/tempRepo.js";

/** @param {string} test The package's test script. */
const pkg = (test) => ({ name: "p", scripts: { test } });

describe("control/testMap detectRunner", () => {
  it("reads the runner from the test script, then from the dependencies", () => {
    /** @type {Array<[object, string|null]>} */
    const cases = [
      [pkg("vitest run"), "vitest"],
      [pkg("react-scripts test"), "react-scripts"],
      [pkg("cross-env CI=1 jest --coverage"), "jest"],
      [pkg("mocha --recursive"), "mocha"],
      [pkg("node --import tsx --test"), "node"],
      [{ devDependencies: { vitest: "^3" } }, "vitest"],
      [pkg("turbo run test"), "script"],
      [pkg('echo "Error: no test specified" && exit 1'), null],
      [{}, null]
    ];
    for (const [json, expected] of cases) assert.equal(detectRunner(json), expected, JSON.stringify(json));
  });
});

describe("control/testMap testPlanFor", () => {
  it("finds the tests that import the file, whatever they are called", () =>
    withFiles(
      {
        "package.json": pkg("vitest run"),
        "src/price.ts": "",
        "src/money.spec.ts": 'import { price } from "./price";',
        "test/deep/all.test.ts": 'import { price } from "../../src/price.js";',
        "src/other.test.ts": 'import x from "./price-list";'
      },
      async (repoDir) => {
        assert.deepEqual(await testPlanFor({ repoDir, file: "src/price.ts" }), {
          exists: true,
          command: "npx vitest run src/money.spec.ts test/deep/all.test.ts",
          testFiles: ["src/money.spec.ts", "test/deep/all.test.ts"]
        });
      }
    ));

  it("falls back to a test named after the file, and counts an import of a folder's index", () =>
    withFiles(
      {
        "package.json": pkg("mocha"),
        "lib/map.js": "",
        "test/map.js": 'require("lib-by-name");',
        "lib/list/index.js": "",
        "test/list.test.js": 'const list = require("../lib/list");'
      },
      async (repoDir) => {
        assert.equal((await testPlanFor({ repoDir, file: "lib/map.js" })).command, "npx mocha test/map.js");
        assert.equal((await testPlanFor({ repoDir, file: "lib/list/index.js" })).command, "npx mocha test/list.test.js");
      }
    ));

  it("runs in the nearest package, and keeps the loaders of node's own test runner", () =>
    withFiles(
      {
        "package.json": { name: "root" },
        "apps/my api/package.json": pkg("node --import tsx --test --test-force-exit test/*.test.ts"),
        "apps/my api/src/a.ts": "",
        "apps/my api/test/a.test.ts": 'import "../src/a.ts";'
      },
      async (repoDir) => {
        assert.equal(
          (await testPlanFor({ repoDir, file: "apps/my api/src/a.ts" })).command,
          "cd 'apps/my api' && node --import tsx --test-force-exit --test test/a.test.ts"
        );
        assert.equal((await packageOf(repoDir, "apps/readme.md"))?.dir, "");
      }
    ));

  it("runs the whole script when the runner is not one it knows", () =>
    withFiles({ "package.json": pkg("./run-tests.sh"), "src/a.js": "", "src/a.test.js": 'import "./a.js";' }, async (repoDir) => {
      assert.equal((await testPlanFor({ repoDir, file: "src/a.js" })).command, "npm test");
    }));

  it("reports no tests for an uncovered file, a repo without a test script, and paths outside the repo", () =>
    withFiles({ "package.json": pkg("jest"), "src/a.js": "", "lone/package.json": {}, "lone/b.js": "", "lone/b.test.js": "" }, async (repoDir) => {
      for (const file of ["src/a.js", "lone/b.js", "README.md", "../src/a.js", "/src/a.js", ".."]) {
        assert.deepEqual(await testPlanFor({ repoDir, file }), { exists: false }, file);
      }
    }));
});
