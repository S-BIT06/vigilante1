#!/usr/bin/env node
// @ts-check
// Stand-in for the `gh` program in tests. Put it first on PATH under the name `gh`.
// It never talks to GitHub. It writes every call to a log and answers from environment variables:
//   FAKE_GH_LOG            file that gets one JSON line per call: { argv, token }
//   FAKE_GH_REPO_API       answer to `gh api repos/<r>` (default: push allowed)
//   FAKE_GH_PRS            answer to `gh pr list` (default "[]")
//   FAKE_GH_PR_URL         answer to `gh pr create`
//   FAKE_GH_FAIL           "<command> <subcommand>" that must fail, for example "pr create"
//   FAKE_GH_FAIL_MESSAGE   stderr text of that failure
//   FAKE_GH_STATE          file that makes `pr create`, `pr list`, `pr edit` and `pr close` stateful: one JSON
//                          line per write, appended atomically, so several processes can share it
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const env = process.env;
const argv = process.argv.slice(2);

if (env.FAKE_GH_LOG) {
  appendFileSync(env.FAKE_GH_LOG, `${JSON.stringify({ argv, token: env.GH_TOKEN ?? null })}\n`);
}

const command = `${argv[0]} ${argv[1]}`;
if (env.FAKE_GH_FAIL === command) {
  process.stderr.write(`${env.FAKE_GH_FAIL_MESSAGE ?? "gh: failed"}\n`);
  process.exit(1);
}

/**
 * @param {string} flag
 * @returns {string}
 */
function flagValue(flag) {
  return argv[argv.indexOf(flag) + 1] ?? "";
}

/** @returns {any[]} Every write so far, oldest first. */
function readState() {
  const file = /** @type {string} */ (env.FAKE_GH_STATE);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** @param {Record<string, any>} entry */
function writeState(entry) {
  appendFileSync(/** @type {string} */ (env.FAKE_GH_STATE), `${JSON.stringify(entry)}\n`);
}

/** @returns {string[]} Every value of a flag that can be given more than once. */
function flagValues(/** @type {string} */ flag) {
  return argv.filter((_value, index) => argv[index - 1] === flag);
}

/** @returns {string} The URL of the PR this call created. */
function createPr() {
  const token = `${process.pid}-${Date.now()}`;
  writeState({ op: "create", token, head: flagValue("--head"), labels: flagValues("--label"), at: new Date().toISOString() });
  const number = readState().filter((entry) => entry.op === "create").findIndex((entry) => entry.token === token) + 1;
  return `https://github.com/bot/async/pull/${number}`;
}

/** @returns {string} PRs with the label, as `gh pr list --json` prints them. */
function listPrs() {
  const entries = readState();
  const isClosed = (/** @type {number} */ number) => entries.some((e) => e.op === "close" && e.number === number);
  const prs = entries
    .filter((entry) => entry.op === "create")
    .map((entry, index) => ({ entry, number: index + 1 }))
    .filter(({ entry, number }) => entry.labels.includes(flagValue("--label")) && (flagValue("--state") === "all" || !isClosed(number)))
    .map(({ entry, number }) => ({
      number,
      url: `https://github.com/bot/async/pull/${number}`,
      state: isClosed(number) ? "CLOSED" : "OPEN",
      isDraft: true,
      headRefName: entry.head,
      createdAt: entry.at
    }));
  return JSON.stringify(prs);
}

/** @param {string} op */
function changePr(op) {
  writeState({ op, number: Number(argv[2]), body: flagValue("--body"), addLabels: flagValues("--add-label") });
  return "";
}

const stateful = Boolean(env.FAKE_GH_STATE);

/** @type {Record<string, () => string>} Each answer is computed only for its own command. */
const answers = {
  "pr list": () => (stateful ? listPrs() : (env.FAKE_GH_PRS ?? "[]")),
  "pr create": () => `${stateful ? createPr() : (env.FAKE_GH_PR_URL ?? "")}\n`,
  "label create": () => "",
  "pr edit": () => (stateful ? changePr("edit") : ""),
  "pr close": () => (stateful ? changePr("close") : "")
};

if (argv[0] === "api" && argv[1]?.startsWith("repos/")) {
  process.stdout.write(env.FAKE_GH_REPO_API ?? '{"permissions":{"push":true}}');
  process.exit(0);
}

if (!(command in answers)) {
  process.stderr.write(`fake gh: unexpected command: ${argv.join(" ")}\n`);
  process.exit(2);
}
process.stdout.write(answers[command]());
