// @ts-check
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runGit } from "../../src/worker/git.js";

/** Test support, not a test: small repositories on disk. */

const IDENTITY = ["-c", "user.name=seed", "-c", "user.email=seed@example.test", "-c", "commit.gpgsign=false"];

/**
 * @param {string} dir
 * @param {Record<string, string|object>} files Path -> text, or an object that is written as JSON.
 * @returns {Promise<void>}
 */
export async function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  }
}

/**
 * Runs `use` with a temporary folder that holds the files, and removes the folder afterwards.
 * @template T
 * @param {Record<string, string|object>} files
 * @param {(dir: string) => Promise<T>} use
 * @returns {Promise<T>}
 */
export async function withFiles(files, use) {
  const dir = await mkdtemp(path.join(tmpdir(), "vigilante-repo-"));
  try {
    await writeFiles(dir, files);
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Commits everything in the folder, which becomes a repository on "main" on the first call.
 * @param {string} dir
 * @param {string} message
 * @returns {Promise<string>} The commit.
 */
export async function commitAll(dir, message) {
  await runGit(["init", "--quiet", "-b", "main"], { cwd: dir });
  await runGit(["add", "-A"], { cwd: dir });
  await runGit([...IDENTITY, "commit", "--quiet", "-m", message], { cwd: dir });
  return (await runGit(["rev-parse", "HEAD"], { cwd: dir })).trim();
}
