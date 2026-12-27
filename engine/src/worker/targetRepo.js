// @ts-check
import path from "node:path";
import { headCommit, installPackages, updateCheckout } from "./checkout.js";
import { runCommand, strippedEnv } from "./command.js";
import { createRepoChecks } from "./repoChecks.js";
import { COMMAND_TIMEOUT_MS } from "./verifier.js";

/**
 * The checkout a process works from: kept at the newest commit, with its packages installed, and
 * able to say which build and tests vouch for a file.
 */

const BASELINE_FILE = "baseline.json";

/**
 * @typedef {Object} TargetRepo
 * @property {() => Promise<void>} update Moves the checkout to the newest commit of the connected branch.
 * @property {() => Promise<void>} install Installs its packages when they changed.
 * @property {(file: string) => Promise<import("./repoChecks.js").FileChecks>} checksFor
 */

/**
 * @param {{ config: import("../shared/config.js").Config, env?: NodeJS.ProcessEnv, log?: (message: string, fields?: Record<string, any>) => void, remoteUrl?: string }} args remoteUrl replaces GitHub, for tests.
 * @returns {TargetRepo} A folder the user set as TARGET_REPO_DIR is only read: update and install then do nothing.
 */
export function createTargetRepo({ config, env = process.env, log, remoteUrl }) {
  const repoDir = path.resolve(config.targetRepoDir);
  const { managedCheckout } = config;
  const checks = createRepoChecks({
    repoDir,
    // CI=true keeps test runners from waiting for changes and Create React App from asking questions.
    run: (command, cwd) => runCommand({ command, cwd, env: { ...strippedEnv(env), CI: "true" }, timeoutMs: COMMAND_TIMEOUT_MS }),
    headCommit: () => headCommit(repoDir),
    cacheFile: managedCheckout ? path.join(path.dirname(repoDir), BASELINE_FILE) : undefined,
    log
  });
  return {
    async update() {
      if (!managedCheckout) return;
      const { targetRepo: repo, baseBranch: branch, token } = config.github;
      await updateCheckout({ repoDir, repo, branch, token, remoteUrl });
    },
    async install() {
      if (managedCheckout) await installPackages({ repoDir, env, log });
    },
    checksFor: checks.checksFor
  };
}
