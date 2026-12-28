// @ts-check
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redact } from "./redact.js";

/**
 * GitHub through the `gh` CLI (docs/ARCHITECTURE.md section 10). The token reaches gh only as the
 * GH_TOKEN environment variable, never in an argument. Every call that writes names the repo
 * with --repo, and only the one repo this client was made for (the job's connected repository) is
 * ever used, after GitHub confirmed that the token may push to it. A pull request can therefore
 * never land on another project, such as the upstream of a fork.
 */

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 8 * 1024 * 1024;
const REPO_FORMAT = /^[\w.-]+\/[\w.-]+$/;
const PR_FIELDS = "number,url,isDraft,headRefName,createdAt";
const PR_URL = /\/pull\/(\d+)\s*$/;
const SUFFIX_FORMAT = /^\/[\w./?=&-]*$/;

export const MIN_PR_INTERVAL_MS = 60_000;
export const LABEL_PREFIX = "vigilante-task-";
/** On every pull request, so they can be counted against the limit of open ones. */
export const COMMON_LABEL = "vigilante";
/** On pull requests whose change no test covers. */
export const UNTESTED_LABEL = "untested";
const MAX_LISTED_PRS = 500;
const LABEL_COLOR = "0E8A16";
const LABEL_DESCRIPTION = "Opened by Vigilante for one task";
const COMMON_LABEL_DESCRIPTION = "Opened by Vigilante";
const UNTESTED_LABEL_COLOR = "FBCA04";
const UNTESTED_LABEL_DESCRIPTION = "No test covers this change; review it by hand";

/**
 * @typedef {Object} PullRequest
 * @property {string} repo "owner/name".
 * @property {number} number
 * @property {string} url
 * @property {boolean} isDraft
 * @property {string} headRefName
 * @property {string} createdAt
 */

/**
 * @typedef {(args: string[], env: NodeJS.ProcessEnv) => Promise<string>} GhRunner
 * Runs gh with these arguments and environment and returns stdout. Throws on a non-zero exit.
 */

/**
 * @typedef {Object} GithubOptions
 * @property {string} token Fine-grained token for the repo. Goes to gh as GH_TOKEN.
 * @property {string} repo The one repository this client may use, "owner/name".
 * @property {string} baseBranch Branch every pull request goes to.
 * @property {string} [owner] When set, the only account whose repositories are used.
 * @property {NodeJS.ProcessEnv} [env] Environment gh inherits. Defaults to process.env.
 * @property {string} [command] The gh program. Defaults to "gh" from PATH.
 * @property {GhRunner} [run] Replaces the real process, for tests.
 * @property {() => number} [now] Milliseconds, for the PR rate limit.
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {number} [minPrIntervalMs] Least time between two PRs of this client.
 */

/** Raised when a repo is not one the bot may write to. Nothing was sent to GitHub. */
export class RepoRefusedError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "RepoRefusedError";
  }
}

/**
 * @param {string} taskId
 * @returns {string} The PR label of a task, for example "vigilante-task-7".
 */
export function labelFor(taskId) {
  return `${LABEL_PREFIX}${taskId}`;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {string} repo
 */
function assertRepoFormat(repo) {
  if (typeof repo !== "string" || !REPO_FORMAT.test(repo)) {
    throw new RepoRefusedError(`Refusing repo "${repo}": expected owner/name`);
  }
}

/**
 * @param {any} raw One entry of `gh pr list --json`.
 * @param {string} repo
 * @returns {PullRequest}
 */
function toPullRequest(raw, repo) {
  return {
    repo,
    number: Number(raw.number),
    url: String(raw.url),
    isDraft: Boolean(raw.isDraft),
    headRefName: String(raw.headRefName ?? ""),
    createdAt: String(raw.createdAt ?? "")
  };
}

/**
 * @param {GithubOptions} options
 */
export function createGithub({
  token,
  repo: allowedRepo,
  baseBranch,
  owner = "",
  env = process.env,
  command = "gh",
  run,
  now = Date.now,
  sleep = realSleep,
  minPrIntervalMs = MIN_PR_INTERVAL_MS
}) {
  /** @type {GhRunner} */
  const exec =
    run ??
    (async (args, childEnv) => {
      const { stdout } = await execFileAsync(command, args, { env: childEnv, maxBuffer: MAX_BUFFER });
      return stdout;
    });
  const ghEnv = { ...env, GH_TOKEN: token, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
  /** @type {Set<string>} */
  const verifiedRepos = new Set();
  /** @type {Set<string>} */
  const knownLabels = new Set();
  let lastCreatedAt = -Infinity;

  /**
   * Runs gh. A failure carries gh's own text with the token masked.
   * @param {string[]} args
   * @returns {Promise<string>}
   */
  async function gh(args) {
    try {
      return await exec(args, ghEnv);
    } catch (error) {
      const failure = /** @type {{ stderr?: string, message?: string }} */ (error);
      const detail = (failure.stderr || failure.message || "unknown error").trim();
      throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${redact(detail, [token])}`);
    }
  }

  /**
   * Refuses any repo but the connected one, and that one too when the token may not push to it. The
   * answer is remembered.
   * @param {string} repo
   * @returns {Promise<void>}
   */
  async function assertWritable(repo) {
    assertRepoFormat(repo);
    if (repo !== allowedRepo) throw new RepoRefusedError(`Refusing ${repo}: this job works on ${allowedRepo}`);
    if (owner && repo.split("/")[0].toLowerCase() !== owner.toLowerCase()) {
      throw new RepoRefusedError(`Refusing ${repo}: only repositories of ${owner} are allowed (GITHUB_OWNER)`);
    }
    if (verifiedRepos.has(repo)) return;
    /** @type {{ full_name?: string, archived?: boolean, permissions?: { push?: boolean } }} */
    let info;
    try {
      info = await getRepoJson(repo);
    } catch (error) {
      throw new RepoRefusedError(`Cannot check ${repo}: ${error instanceof Error ? error.message : String(error)}`);
    }
    // GitHub follows renames, so an old name can answer for a repository that now has another one.
    if (info.full_name && info.full_name.toLowerCase() !== repo.toLowerCase()) {
      throw new RepoRefusedError(`Refusing ${repo}: it is now called ${info.full_name}. Connect it again under that name.`);
    }
    if (info.archived) throw new RepoRefusedError(`Refusing ${repo}: it is archived, so nothing can be pushed to it`);
    if (info.permissions?.push !== true) {
      throw new RepoRefusedError(`Refusing ${repo}: the token has no permission to push to it (it needs Contents and Pull requests write)`);
    }
    verifiedRepos.add(repo);
  }

  /**
   * Waits until the per-worker limit of one PR per interval allows another.
   * @returns {Promise<void>}
   */
  async function waitForPrSlot() {
    const wait = lastCreatedAt + minPrIntervalMs - now();
    if (wait > 0) await sleep(wait);
    lastCreatedAt = now();
  }

  /**
   * @param {{ repo: string, label: string }} args
   * @returns {Promise<PullRequest[]>} Open PRs with this label, newest first.
   */
  async function listPrsByLabel({ repo, label }) {
    await assertWritable(repo);
    const out = await gh(["pr", "list", "--repo", repo, "--label", label, "--state", "open", "--json", PR_FIELDS, "--limit", "20"]);
    const rows = /** @type {any[]} */ (JSON.parse(out || "[]"));
    return rows.map((row) => toPullRequest(row, repo)).sort((a, b) => b.number - a.number);
  }

  /**
   * @param {{ repo: string, label: string }} args
   * @returns {Promise<PullRequest|null>} The newest open PR with the label, or null.
   */
  async function findPrByLabel(args) {
    return (await listPrsByLabel(args))[0] ?? null;
  }

  /**
   * Every pull request Vigilante ever opened in the repo, whatever became of it.
   * @param {string} repo
   * @returns {Promise<Array<{ url: string, state: "OPEN"|"CLOSED"|"MERGED" }>>}
   */
  async function listOurPrs(repo) {
    await assertWritable(repo);
    const out = await gh(["pr", "list", "--repo", repo, "--label", COMMON_LABEL, "--state", "all", "--json", "url,state", "--limit", String(MAX_LISTED_PRS)]);
    return JSON.parse(out || "[]");
  }

  /**
   * @param {string} repo
   * @returns {Promise<number>} Vigilante pull requests waiting for a review.
   */
  async function countOpenPrs(repo) {
    await assertWritable(repo);
    const out = await gh(["pr", "list", "--repo", repo, "--label", COMMON_LABEL, "--state", "open", "--json", "number", "--limit", String(MAX_LISTED_PRS)]);
    return JSON.parse(out || "[]").length;
  }

  /**
   * @param {string} repo
   * @param {string} name
   * @param {string} color
   * @param {string} description
   */
  async function ensureLabel(repo, name, color, description) {
    if (knownLabels.has(name)) return;
    await gh(["label", "create", name, "--repo", repo, "--force", "--color", color, "--description", description]);
    knownLabels.add(name);
  }

  /**
   * Opens a draft PR against the base branch, creating the labels first when they are missing.
   * @param {{ repo: string, head: string, title: string, body: string, label: string }} args
   * @returns {Promise<PullRequest>}
   */
  async function createDraftPr({ repo, head, title, body, label }) {
    await assertWritable(repo);
    await waitForPrSlot();
    await ensureLabel(repo, label, LABEL_COLOR, LABEL_DESCRIPTION);
    await ensureLabel(repo, COMMON_LABEL, LABEL_COLOR, COMMON_LABEL_DESCRIPTION);
    const out = await gh([
      "pr", "create", "--repo", repo, "--base", baseBranch, "--head", head,
      "--title", title, "--body", body, "--label", label, "--label", COMMON_LABEL, "--draft"
    ]);
    const url = out.trim().split("\n").pop() ?? "";
    const match = PR_URL.exec(url);
    if (!match) throw new Error("gh pr create did not print a pull request URL");
    return { repo, number: Number(match[1]), url, isDraft: true, headRefName: head, createdAt: new Date(now()).toISOString() };
  }

  /**
   * Replaces the text of a pull request, and labels it untested when no test covers its change.
   * @param {{ repo: string, number: number, body: string, untested: boolean }} args
   * @returns {Promise<void>}
   */
  async function updatePr({ repo, number, body, untested }) {
    await assertWritable(repo);
    const label = untested ? ["--add-label", UNTESTED_LABEL] : [];
    if (untested) await ensureLabel(repo, UNTESTED_LABEL, UNTESTED_LABEL_COLOR, UNTESTED_LABEL_DESCRIPTION);
    await gh(["pr", "edit", String(number), "--repo", repo, "--body", body, ...label]);
  }

  /**
   * @param {{ repo: string, number: number, comment: string }} args
   * @returns {Promise<void>}
   */
  async function closePr({ repo, number, comment }) {
    await assertWritable(repo);
    await gh(["pr", "close", String(number), "--repo", repo, "--comment", comment]);
  }

  /**
   * Reads one repository endpoint with GET. Only paths under repos/<owner>/<name> are allowed.
   * @param {string} repo
   * @param {string} [suffix] For example "/actions/permissions".
   * @returns {Promise<any>} The parsed JSON answer.
   */
  async function getRepoJson(repo, suffix = "") {
    assertRepoFormat(repo);
    if (suffix && (!SUFFIX_FORMAT.test(suffix) || suffix.includes(".."))) throw new RepoRefusedError(`Refusing API path "${suffix}"`);
    return JSON.parse(await gh(["api", `repos/${repo}${suffix}`]));
  }

  return { listPrsByLabel, findPrByLabel, listOurPrs, countOpenPrs, createDraftPr, updatePr, closePr, assertWritable, getRepoJson };
}
