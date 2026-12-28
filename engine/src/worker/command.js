// @ts-check
import { spawn } from "node:child_process";
import { redact } from "../shared/redact.js";

/**
 * Runs commands of the target repository: its install, build and tests. They are other people's
 * code, so they get a small environment without any key, a time limit, and their own process group,
 * so that nothing they start outlives them.
 */

/**
 * @typedef {Object} CommandRun
 * @property {number|null} exitCode
 * @property {boolean} timedOut
 * @property {string} output The end of stdout and stderr, in the order they came.
 */

/** Builds, tests and scans can use every CPU. At a low priority they leave room for PostgreSQL and the control process beside them. */
const NICE = "/usr/bin/nice";
const LOW_PRIORITY = "10";
const KILL_GRACE_MS = 5000;
const OUTPUT_KEEP_CHARS = 200_000;
const ENV_NAMES = ["PATH", "HOME", "LANG", "TZ"];
/** A machine behind a proxy needs these to install packages. */
const PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];
const SECRET_LIKE_NAME = /TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL/i;

export const ERROR_MAX_LINES = 15;

/**
 * Keeps only what a build or a test run needs. Tokens, the database URL and anything unknown are dropped.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function strippedEnv(env) {
  /** @type {NodeJS.ProcessEnv} */
  const kept = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const isNodeSetting = name.startsWith("NODE_") && !SECRET_LIKE_NAME.test(name);
    if (ENV_NAMES.includes(name) || isNodeSetting) kept[name] = value;
  }
  return kept;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv} The stripped environment plus the proxy, for package managers.
 */
export function installEnv(env) {
  const kept = strippedEnv(env);
  for (const name of PROXY_NAMES) {
    if (env[name]) kept[name] = env[name];
  }
  // Without this, corepack waits for an answer on a terminal nobody is watching.
  return { ...kept, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
}

/**
 * Runs one shell command in its own process group and never throws. On timeout the whole group is
 * stopped with SIGTERM, then SIGKILL.
 * @param {{ command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, killGraceMs?: number }} args
 * @returns {Promise<CommandRun>}
 */
export function runCommand({ command, cwd, env, timeoutMs, killGraceMs = KILL_GRACE_MS }) {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    /** @type {NodeJS.Timeout|undefined} */
    let killTimer;
    const child = spawn(NICE, ["-n", LOW_PRIORITY, "/bin/sh", "-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });

    /** @param {NodeJS.Signals} signal */
    function signalGroup(signal) {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // ESRCH: nothing left in the group.
      }
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => signalGroup("SIGKILL"), killGraceMs);
    }, timeoutMs);

    /** @param {number|null} exitCode */
    function settle(exitCode) {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      if (timedOut) signalGroup("SIGKILL");
      resolve({ exitCode, timedOut, output });
    }

    /** @param {string} chunk */
    function collect(chunk) {
      output = (output + chunk).slice(-OUTPUT_KEEP_CHARS);
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", collect);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", collect);
    child.on("error", (error) => {
      collect(`could not start the command: ${error.message}`);
      settle(null);
    });
    child.on("close", (code) => settle(code));
  });
}

/**
 * The lines of a failed run worth showing, with secrets masked.
 * @param {string} output
 * @param {string[]} [secrets]
 * @param {number} [maxLines]
 * @returns {string}
 */
export function failureLines(output, secrets = [], maxLines = ERROR_MAX_LINES) {
  const lines = redact(output, secrets).split(/\r?\n/);
  const failing = lines.findIndex((line) => /^\s*\d+ failing\b/.test(line));
  return lines
    .slice(Math.max(failing, 0))
    .filter((line) => line.trim() !== "")
    .slice(0, maxLines)
    .join("\n");
}
