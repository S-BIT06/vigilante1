// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadConfig } from "../src/shared/config.js";
import { configForJob, repoSlug } from "../src/shared/connections.js";
import { matchesAny, matchesGlob } from "../src/shared/glob.js";
import { decryptSecret, encryptSecret } from "../src/shared/secretBox.js";

const KEY = "a".repeat(64);

describe("shared/secretBox", () => {
  it("reads back what it wrote, for a hex key and for any other text", () => {
    for (const key of [KEY, "a pass phrase"]) assert.equal(decryptSecret(encryptSecret("tok-1", key), key), "tok-1");
    assert.notEqual(encryptSecret("tok-1", KEY).ciphertext, encryptSecret("tok-1", KEY).ciphertext);
  });

  it("says what to do when the keys differ or the text was changed, and shows neither", () => {
    const blob = encryptSecret("tok-1", KEY);
    for (const [changed, key] of /** @type {const} */ ([[blob, "b".repeat(64)], [{ ...blob, ciphertext: "AAAAAAA=" }, KEY]])) {
      assert.throws(() => decryptSecret(changed, key), /^Error: Cannot read a saved key: ENCRYPTION_MASTER_KEY differs between the app and the engine/);
    }
  });
});

describe("shared/glob", () => {
  it("matches the patterns people type for excluded files", () => {
    /** @type {Array<[string, string, boolean]>} */
    const cases = [
      ["src/a.js", "src/a.js", true],
      ["./src/a.js".slice(2), "./src/a.js", true],
      ["dist/js/a.js", "dist", true],
      ["dist/js/a.js", "dist/", true],
      ["distance/a.js", "dist", false],
      ["src/deep/a.test.js", "**/*.test.js", true],
      ["a.test.js", "**/*.test.js", true],
      ["src/a.js", "src/*.js", true],
      ["src/deep/a.js", "src/*.js", false],
      ["src/deep/a.js", "src/**", true],
      ["src/axjs", "src/a.js", false],
      ["src/a.js", "", false]
    ];
    for (const [file, pattern, expected] of cases) assert.equal(matchesGlob(file, pattern), expected, `${file} ~ ${pattern}`);
    assert.equal(matchesAny("b.js", ["a.js", "b.js"]), true);
    assert.equal(matchesAny("b.js", []), false);
  });
});

describe("shared/connections", () => {
  const env = { DATABASE_URL: "postgres://x", WORKER_ID: "w1", ENCRYPTION_MASTER_KEY: KEY, CHECKOUTS_DIR: "/data" };
  const connection = {
    repo: "Me/App", branch: "main", sonar_project_key: "me_app", sonar_organization: "me",
    github_token: encryptSecret("gh-token", KEY), sonar_token: encryptSecret("sonar-token", KEY)
  };

  it("gives the job the repository, branch and keys of its connection, and its own checkout", () => {
    const config = configForJob(loadConfig(env, { role: "worker" }), { repo: "Me/App", answers: {} }, connection);
    assert.deepEqual([config.github.token, config.github.targetRepo, config.github.baseBranch], ["gh-token", "Me/App", "main"]);
    assert.deepEqual([config.sonar.token, config.sonar.organization, config.sonar.targetProjectKey], ["sonar-token", "me", "me_app"]);
    assert.equal(config.targetRepoDir, path.join("/data", "me__app", "w1", "repo"));
    assert.equal(config.managedCheckout, true);
    assert.equal(config.github.maxOpenPrs, 10);
  });

  it("takes the branch and the pull request limit from the shift, but never more than ten", () => {
    const base = loadConfig(env, { role: "worker" });
    const at = (/** @type {any} */ answers) => configForJob(base, { repo: "Me/App", answers }, connection).github;
    assert.equal(at({ branch: "develop" }).baseBranch, "develop");
    assert.deepEqual([3, "4", 50, 0, -1, "lots", undefined].map((maxOpenPrs) => at({ maxOpenPrs }).maxOpenPrs), [3, 4, 10, 10, 10, 10, 10]);
  });

  it("uses its own settings only for its own repository", () => {
    const own = loadConfig({ ...env, SONAR_TOKEN: "s", SONAR_ORGANIZATION: "o", SONAR_PROJECT_KEY: "p", GITHUB_TOKEN: "g", GITHUB_REPO: "me/own" }, { role: "worker" });
    assert.equal(configForJob(own, { repo: "me/own", answers: null }, null).github.token, "g");
    assert.throws(() => configForJob(own, { repo: "me/other", answers: null }, null), /me\/other is not connected: connect it in the app/);
  });

  it("names the missing master key", () => {
    const { ENCRYPTION_MASTER_KEY: _key, ...without } = { ...env, SONAR_TOKEN: "s", SONAR_ORGANIZATION: "o", SONAR_PROJECT_KEY: "p", GITHUB_TOKEN: "g", GITHUB_REPO: "me/own" };
    assert.throws(() => configForJob(loadConfig(without, { role: "worker" }), { repo: "Me/App", answers: {} }, connection), /ENCRYPTION_MASTER_KEY/);
  });

  it("repoSlug gives every repository a folder of its own", () => {
    assert.equal(repoSlug("Me/App.js"), "me__app.js");
  });
});
