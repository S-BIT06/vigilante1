// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { foldersWithModules, installPackages, installPlan, updateCheckout } from "../src/worker/checkout.js";
import { commitAll, withFiles, writeFiles } from "./support/tempRepo.js";

describe("worker/checkout installPlan", () => {
  it("installs from the lock file of each package manager, and what a lone package.json needs", () =>
    withFiles(
      {
        "package.json": { dependencies: { a: "1" } }, "package-lock.json": "{}",
        "packages/x/package.json": { dependencies: { b: "1" } },
        "web/package.json": {}, "web/yarn.lock": "# yarn lockfile v1\n",
        "api/package.json": {}, "api/pnpm-lock.yaml": "",
        "node_modules/z/package.json": {}, "node_modules/z/package-lock.json": "{}"
      },
      async (dir) => {
        assert.deepEqual((await installPlan(dir)).map((step) => [step.dir, step.command]).sort(), [
          ["", "npm ci --no-audit --no-fund"],
          ["api", "corepack pnpm install --frozen-lockfile"],
          ["web", "corepack yarn install --frozen-lockfile"]
        ], "packages/x belongs to the root's workspace");
      }
    ));

  it("installs without a lock file, and nothing when there are no dependencies", async () => {
    await withFiles({ "package.json": { devDependencies: { a: "1" } } }, async (dir) => {
      assert.match((await installPlan(dir))[0].command, /^npm install --no-package-lock/);
    });
    await withFiles({ "package.json": {} }, async (dir) => assert.deepEqual(await installPlan(dir), []));
  });
});

describe("worker/checkout installPackages", () => {
  it("installs once, and again only when the packages change or the install failed", () =>
    withFiles({ "repo/package.json": { dependencies: { a: "1" } } }, async (dir) => {
      const repoDir = path.join(dir, "repo");
      let exitCode = 1;
      let runs = 0;
      const run = async () => {
        runs += 1;
        return { exitCode, timedOut: false, output: "npm error 404 no such package" };
      };
      await assert.rejects(installPackages({ repoDir, env: {}, run }), /Installing the packages of the repository failed.*404/);
      exitCode = 0;
      assert.equal(await installPackages({ repoDir, env: {}, run }), true);
      assert.equal(await installPackages({ repoDir, env: {}, run }), false);
      await writeFile(path.join(repoDir, "package.json"), JSON.stringify({ dependencies: { a: "2" } }));
      assert.equal(await installPackages({ repoDir, env: {}, run }), true);
      assert.equal(runs, 3);
    }));
});

describe("worker/checkout updateCheckout", () => {
  it("clones, then follows the branch, and throws away local changes to tracked files", () =>
    withFiles({ "origin/a.js": "one\n" }, async (dir) => {
      const origin = path.join(dir, "origin");
      const repoDir = path.join(dir, "work", "repo");
      const args = { repoDir, repo: "me/app", branch: "main", remoteUrl: origin };
      const first = await commitAll(origin, "one");
      await mkdir(repoDir, { recursive: true });
      await writeFile(path.join(repoDir, "leftover"), "from a clone that was cut off");
      assert.equal(await updateCheckout(args), first);

      await writeFiles(origin, { "a.js": "two\n" });
      const second = await commitAll(origin, "two");
      await writeFiles(repoDir, { "a.js": "changed by a build\n", "node_modules/x/index.js": "" });
      assert.equal(await updateCheckout(args), second);
      assert.equal(await readFile(path.join(repoDir, "a.js"), "utf8"), "two\n");
      assert.deepEqual(await foldersWithModules(repoDir), [""], "installed packages stay");
    }));

  it("refuses a branch name that git would read as an option", async () => {
    await assert.rejects(updateCheckout({ repoDir: "/nowhere/x", repo: "a/b", branch: "--upload-pack=x" }), /Unsafe branch/);
  });
});
