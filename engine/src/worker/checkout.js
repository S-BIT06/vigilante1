// @ts-check
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isFile, readPackage } from "../control/testMap.js";
import { failureLines, installEnv, runCommand } from "./command.js";
import { assertSafeRef, authFor, runGit } from "./git.js";

/**
 * The engine's own clone of a connected repository: made on first use, moved to the newest commit of
 * the connected branch, with its packages installed. Only clones the engine made are touched here
 * (config.managedCheckout); a folder the user set as TARGET_REPO_DIR is never reset or installed.
 */

export const INSTALL_TIMEOUT_MS = 15 * 60_000;
const GITHUB_URL = "https://github.com";
const INSTALL_STAMP = "installed.json";
const SKIPPED_FOLDERS = new Set(["node_modules", ".git", ".worktrees", "dist", "build", "coverage", "out", ".next", "vendor"]);
const MAX_DEPTH = 3;

/** Lock file -> the command that installs exactly what it says. */
const LOCK_FILES = Object.freeze(/** @type {Array<[string, string]>} */ ([
  ["package-lock.json", "npm ci --no-audit --no-fund"],
  ["npm-shrinkwrap.json", "npm ci --no-audit --no-fund"],
  ["pnpm-lock.yaml", "corepack pnpm install --frozen-lockfile"],
  ["yarn.lock", "corepack yarn install --immutable"],
  ["bun.lock", "npx --yes bun install --frozen-lockfile"],
  ["bun.lockb", "npx --yes bun install --frozen-lockfile"]
]));
const YARN_CLASSIC = "corepack yarn install --frozen-lockfile";
const NO_LOCK = "npm install --no-package-lock --no-audit --no-fund";

/**
 * @typedef {Object} InstallStep
 * @property {string} dir Relative to the repo root.
 * @property {string} command
 * @property {string} hash Changes when the packages to install change.
 */

/**
 * @param {string} repoDir
 * @param {string} dir
 * @returns {Promise<InstallStep|null>} How to install one package folder, or null when it has nothing to install.
 */
async function installStep(repoDir, dir) {
  const manifest = await readFile(path.join(repoDir, dir, "package.json"), "utf8").catch(() => null);
  if (manifest === null) return null;
  for (const [name, command] of LOCK_FILES) {
    const lock = await readFile(path.join(repoDir, dir, name)).catch(() => null);
    if (lock === null) continue;
    const isClassic = name === "yarn.lock" && lock.includes("# yarn lockfile v1");
    return { dir, command: isClassic ? YARN_CLASSIC : command, hash: createHash("sha256").update(manifest).update(lock).digest("hex") };
  }
  const pkg = await readPackage(repoDir, dir);
  const hasPackages = pkg && [pkg.json.dependencies, pkg.json.devDependencies].some((group) => Object.keys(group ?? {}).length > 0);
  return hasPackages ? { dir, command: NO_LOCK, hash: createHash("sha256").update(manifest).digest("hex") } : null;
}

/**
 * @param {string} repoDir
 * @param {string} dir
 * @param {number} depth
 * @returns {Promise<string[]>} Folders with a package.json of their own, the root first.
 */
async function packageFolders(repoDir, dir = "", depth = 0) {
  const entries = await readdir(path.join(repoDir, dir), { withFileTypes: true }).catch(() => []);
  const here = entries.some((entry) => entry.name === "package.json" && entry.isFile()) ? [dir] : [];
  if (depth >= MAX_DEPTH) return here;
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIPPED_FOLDERS.has(entry.name) || entry.name.startsWith(".")) continue;
    here.push(...(await packageFolders(repoDir, path.posix.join(dir, entry.name), depth + 1)));
  }
  return here;
}

/**
 * The installs a repository needs: the root, and every folder with a lock file of its own. Folders
 * without one belong to a workspace of the root, unless the root installs nothing.
 * @param {string} repoDir
 * @returns {Promise<InstallStep[]>}
 */
export async function installPlan(repoDir) {
  /** @type {InstallStep[]} */
  const steps = [];
  for (const dir of await packageFolders(repoDir)) {
    const step = await installStep(repoDir, dir);
    if (!step) continue;
    const isWorkspaceMember = dir !== "" && step.command === NO_LOCK && steps.some(({ dir: parent }) => parent === "" || dir.startsWith(`${parent}/`));
    if (!isWorkspaceMember) steps.push(step);
  }
  return steps;
}

/**
 * Installs the packages when they are not installed yet or have changed.
 * @param {{ repoDir: string, env: NodeJS.ProcessEnv, run?: typeof runCommand, log?: (message: string, fields?: Record<string, any>) => void }} args
 * @returns {Promise<boolean>} Whether anything was installed.
 * @throws {Error} When an install fails.
 */
export async function installPackages({ repoDir, env, run = runCommand, log }) {
  const steps = await installPlan(repoDir);
  const stampFile = path.join(path.dirname(repoDir), INSTALL_STAMP);
  const stamp = JSON.stringify(steps);
  if ((await readFile(stampFile, "utf8").catch(() => "")) === stamp) return false;
  for (const { dir, command } of steps) {
    log?.("installing packages", { dir: dir || ".", command });
    const result = await run({ command, cwd: path.join(repoDir, dir), env: installEnv(env), timeoutMs: INSTALL_TIMEOUT_MS });
    if (result.exitCode !== 0 || result.timedOut) {
      const why = result.timedOut ? "took too long" : failureLines(result.output);
      throw new Error(`Installing the packages of ${dir || "the repository"} failed (${command}): ${why}`);
    }
  }
  await writeFile(stampFile, stamp);
  return steps.length > 0;
}

/**
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
async function isClone(dir) {
  return stat(path.join(dir, ".git")).then(() => true, () => false);
}

/**
 * Clones the repository, or moves the existing clone to the newest commit of the branch.
 * @param {{ repoDir: string, repo: string, branch: string, token?: string, remoteUrl?: string }} args remoteUrl replaces GitHub, for tests.
 * @returns {Promise<string>} The commit the checkout is at.
 */
export async function updateCheckout({ repoDir, repo, branch, token, remoteUrl = `${GITHUB_URL}/${repo}.git` }) {
  assertSafeRef("branch", branch);
  const auth = authFor(token);
  if (!(await isClone(repoDir))) {
    // An earlier clone that was cut off has no .git yet, and git refuses a folder that is not empty.
    await rm(repoDir, { recursive: true, force: true });
    await mkdir(path.dirname(repoDir), { recursive: true });
    await runGit([...auth.args, "clone", "--no-checkout", remoteUrl, repoDir], { env: auth.env });
  }
  await runGit([...auth.args, "fetch", "--prune", "origin"], { cwd: repoDir, env: auth.env });
  await runGit(["checkout", "--force", "--detach", `refs/remotes/origin/${branch}`], { cwd: repoDir });
  return headCommit(repoDir);
}

/**
 * @param {string} repoDir
 * @returns {Promise<string>}
 */
export async function headCommit(repoDir) {
  return (await runGit(["rev-parse", "HEAD"], { cwd: repoDir })).trim();
}

/**
 * Every folder of the checkout with installed packages, for linking into a worktree.
 * @param {string} repoDir
 * @returns {Promise<string[]>} Relative to the repo root, for example ["", "client"].
 */
export async function foldersWithModules(repoDir) {
  const folders = [...new Set(["", ...(await packageFolders(repoDir))])];
  const withModules = await Promise.all(folders.map((dir) => stat(path.join(repoDir, dir, "node_modules")).then((info) => info.isDirectory(), () => false)));
  return folders.filter((_dir, index) => withModules[index]);
}

/**
 * @param {string} repoDir
 * @returns {Promise<boolean>} Whether the repository has its own scanner settings.
 */
export function hasSonarProperties(repoDir) {
  return isFile(path.join(repoDir, "sonar-project.properties"));
}
