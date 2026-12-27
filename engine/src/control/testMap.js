// @ts-check
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Finds the tests of a source file in any JavaScript or TypeScript repository, and the command that
 * runs just those tests. A test belongs to a file when it is named after it (map.test.js, test/map.js)
 * or imports it. Everything is read from the checkout; nothing from the repository is executed here.
 */

/**
 * @typedef {Object} TestPlan
 * @property {boolean} exists Whether a test covers the file.
 * @property {string} [command] Runs the tests of the file, from the repo root.
 * @property {string[]} [testFiles] The tests, relative to the repo root.
 */

/**
 * @typedef {"vitest"|"jest"|"react-scripts"|"mocha"|"ava"|"node"|"script"} Runner
 * "script": a test script we do not know. Only the whole script can be run.
 */

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_NAME = /[._-](?:test|spec)$/;
const TEST_FOLDERS = new Set(["test", "tests", "__tests__", "spec", "specs"]);
const SKIPPED_FOLDERS = new Set(["node_modules", ".git", ".worktrees", "dist", "build", "coverage", "out", ".next", "vendor"]);
const MAX_TEST_FILES = 4000;
const MAX_TEST_BYTES = 512 * 1024;
const NODE_FLAG = /^--(?:import|require|loader|experimental-[\w-]+|test-force-exit|conditions|env-file(?:-if-exists)?)(?:=|$)/;
const FLAGS_WITH_VALUE = new Set(["--import", "--require", "-r", "--loader", "--conditions", "--env-file", "--env-file-if-exists"]);

/**
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} value
 * @returns {string} One shell word.
 */
export function shellWord(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * @param {string} file Path relative to the repo root.
 * @returns {string|null} The normalized posix path, or null when it leaves the repo.
 */
function normalizeRepoPath(file) {
  const normalized = path.posix.normalize(file);
  if (path.posix.isAbsolute(normalized) || normalized === ".." || normalized.startsWith("../")) return null;
  return normalized;
}

/**
 * @typedef {Object} Package
 * @property {string} dir Folder of the package.json, relative to the repo root ("" for the root).
 * @property {Record<string, any>} json
 */

/**
 * @param {string} repoDir
 * @param {string} dir
 * @returns {Promise<Package|null>}
 */
export async function readPackage(repoDir, dir) {
  try {
    const json = JSON.parse(await readFile(path.join(repoDir, dir, "package.json"), "utf8"));
    return json && typeof json === "object" ? { dir, json } : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} repoDir
 * @param {string} file Relative to the repo root.
 * @returns {Promise<Package|null>} The nearest package.json at or above the file, inside the repo.
 */
export async function packageOf(repoDir, file) {
  const relative = normalizeRepoPath(file);
  if (relative === null) return null;
  let dir = path.posix.dirname(relative);
  for (;;) {
    const found = await readPackage(repoDir, dir === "." ? "" : dir);
    if (found) return found;
    if (dir === "." || dir === "/") return null;
    dir = path.posix.dirname(dir);
  }
}

/**
 * @param {Record<string, any>} json A package.json.
 * @returns {Runner|null} Null: the package has no tests.
 */
export function detectRunner(json) {
  const script = String(json.scripts?.test ?? "");
  const known = /** @type {Array<[RegExp, Runner]>} */ ([
    [/\bvitest\b/, "vitest"],
    [/\breact-scripts test\b/, "react-scripts"],
    [/\bjest\b/, "jest"],
    [/\bmocha\b/, "mocha"],
    [/\bava\b/, "ava"],
    [/\bnode\b.*\s--test\b/, "node"]
  ]).find(([pattern]) => pattern.test(script));
  if (known) return known[1];
  const dependencies = { ...json.dependencies, ...json.devDependencies };
  const installed = /** @type {Runner[]} */ (["vitest", "jest", "mocha", "ava"]).find((name) => name in dependencies);
  if (installed) return installed;
  // npm writes this placeholder into every new package.json.
  return script === "" || script.includes("no test specified") ? null : "script";
}

/**
 * @param {string} script
 * @returns {string} The loader flags of a `node ... --test` script, which single test files need too.
 */
function nodeFlags(script) {
  const words = script.split(/\s+/);
  const start = words.findIndex((word) => word === "node" || word.endsWith("/node"));
  /** @type {string[]} */
  const flags = [];
  for (let i = start + 1; i > 0 && i < words.length; i++) {
    const isFlag = NODE_FLAG.test(words[i]) || words[i] === "-r";
    if (!isFlag) continue;
    flags.push(words[i]);
    if (FLAGS_WITH_VALUE.has(words[i]) && words[i + 1]) flags.push(words[++i]);
  }
  return flags.map((flag) => `${flag} `).join("");
}

/**
 * @param {string} dir
 * @param {string} command
 * @returns {string} The command, run in the package's folder.
 */
export function inPackage(dir, command) {
  return dir === "" ? command : `cd ${shellWord(dir)} && ${command}`;
}

/**
 * @param {Package} pkg
 * @param {string[]} testFiles Relative to the repo root.
 * @returns {string|null} Null when only the whole test script can be run.
 */
export function commandForTests(pkg, testFiles) {
  const files = testFiles.map((file) => shellWord(path.posix.relative(pkg.dir || ".", file))).join(" ");
  switch (detectRunner(pkg.json)) {
    case "vitest":
      return inPackage(pkg.dir, `npx vitest run ${files}`);
    case "jest":
      return inPackage(pkg.dir, `npx jest --ci --runTestsByPath ${files}`);
    case "react-scripts":
      return inPackage(pkg.dir, `npx react-scripts test --watchAll=false --runTestsByPath ${files}`);
    case "mocha":
      return inPackage(pkg.dir, `npx mocha ${files}`);
    case "ava":
      return inPackage(pkg.dir, `npx ava ${files}`);
    case "node":
      return inPackage(pkg.dir, `node ${nodeFlags(String(pkg.json.scripts?.test ?? ""))}--test ${files}`);
    default:
      return null;
  }
}

/**
 * @param {string} relative
 * @returns {boolean} Whether the path is a test itself.
 */
function isTestFile(relative) {
  const stem = path.posix.basename(relative).replace(SOURCE, "");
  return SOURCE.test(relative) && (TEST_NAME.test(stem) || path.posix.dirname(relative).split("/").some((folder) => TEST_FOLDERS.has(folder)));
}

/**
 * @param {string} repoDir
 * @param {string} dir Relative to the repo root.
 * @param {string[]} found Filled in place.
 */
async function collectTests(repoDir, dir, found) {
  const entries = await readdir(path.join(repoDir, dir), { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (found.length >= MAX_TEST_FILES) return;
    const relative = path.posix.join(dir, entry.name);
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) await collectTests(repoDir, relative, found);
    else if (entry.isFile() && isTestFile(relative)) found.push(relative);
  }
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bmock\s*\(\s*)["'](\.{1,2}\/[^"']+|\.{1,2})["']/g;

/**
 * @param {string} testFile Relative to the repo root.
 * @param {string} source
 * @param {string} target The source file, relative to the repo root.
 * @returns {boolean} Whether the test imports the file by a relative path.
 */
function imports(testFile, source, target) {
  const bare = target.replace(SOURCE, "");
  const wanted = new Set([target, bare, ...(path.posix.basename(bare) === "index" ? [path.posix.dirname(bare)] : [])]);
  for (const [, specifier] of source.matchAll(IMPORT)) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(testFile), specifier)).replace(/\/$/, "");
    // TypeScript sources are imported with the extension they compile to: "./a.js" means a.ts.
    if (wanted.has(resolved) || wanted.has(resolved.replace(SOURCE, ""))) return true;
  }
  return false;
}

/**
 * @param {string} testFile
 * @param {string} target
 * @returns {boolean} Whether the test is named after the file: map.test.ts, or test/map.js for lib/map.js.
 */
function isNamedAfter(testFile, target) {
  const testStem = path.posix.basename(testFile).replace(SOURCE, "").replace(TEST_NAME, "").replace(/\.unit$/, "");
  const stem = path.posix.basename(target).replace(SOURCE, "");
  // "index" says nothing about which index file is meant; only an import does.
  return testStem === stem && stem !== "index";
}

/**
 * @param {string} repoDir
 * @param {string} file Normalized, relative to the repo root.
 * @param {string} packageDir
 * @returns {Promise<string[]>} Tests that import the file, or else tests named after it.
 */
async function findTests(repoDir, file, packageDir) {
  /** @type {string[]} */
  const tests = [];
  await collectTests(repoDir, packageDir, tests);
  /** @type {string[]} */
  const importing = [];
  for (const test of tests) {
    const full = path.join(repoDir, test);
    if ((await stat(full)).size > MAX_TEST_BYTES) continue;
    if (imports(test, await readFile(full, "utf8"), file)) importing.push(test);
  }
  return importing.length > 0 ? importing : tests.filter((test) => isNamedAfter(test, file));
}

/**
 * Finds the tests of one file of the target repo.
 * @param {{ repoDir: string, file: string }} args repoDir is the checkout; file is relative to it.
 * @returns {Promise<TestPlan>}
 */
export async function testPlanFor({ repoDir, file }) {
  const relative = normalizeRepoPath(file);
  if (relative === null || !SOURCE.test(relative)) return { exists: false };
  const pkg = await packageOf(repoDir, relative);
  if (!pkg || detectRunner(pkg.json) === null) return { exists: false };
  const testFiles = await findTests(repoDir, relative, pkg.dir);
  if (testFiles.length === 0) return { exists: false };
  return { exists: true, command: commandForTests(pkg, testFiles) ?? inPackage(pkg.dir, "npm test"), testFiles };
}
