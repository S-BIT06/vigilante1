// @ts-check
import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import * as parser from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import { builtinRules } from "eslint/use-at-your-own-risk";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import tseslint from "typescript-eslint";

/**
 * Runs SonarQube's rules on one file, before and after a fix, and prints where each rule reports.
 * SonarQube's analyser for JavaScript and TypeScript is built from these same ESLint rules
 * (eslint-plugin-sonarjs, and the ESLint, typescript-eslint and unicorn rules it reuses).
 *
 * It is a program of its own because reading a large TypeScript project blocks for many seconds,
 * and the worker must keep sending its heartbeat meanwhile. Input: one JSON object on stdin.
 */

/**
 * @typedef {Object} RuleCheckInput
 * @property {string} cwd The checkout.
 * @property {string} file Relative to cwd.
 * @property {string} before Text of the file before the fix.
 * @property {string} after
 * @property {string[]} rules Bare rule keys.
 */

/**
 * @typedef {Record<string, { before: number[], after: number[] }|null>} RuleReports Lines each rule reports. Null: no local version of the rule could be run.
 */

const SHARED_RULES = new URL("../../config/local-rules.json", import.meta.url);
const NEEDS_PROJECT = /project service|parserOptions\.project/i;

/** @type {Record<string, any>} */
const plugins = { sonarjs, unicorn, "@typescript-eslint": tseslint.plugin };

/** @returns {Promise<Map<string, string[]>>} Sonar rule key -> ESLint rule ids. */
async function loadRuleIds() {
  const ids = new Map(Object.entries(JSON.parse(await readFile(SHARED_RULES, "utf8"))));
  const own = /** @type {Record<string, any>} */ (/** @type {any} */ (sonarjs).rules);
  for (const [name, rule] of Object.entries(own)) {
    const key = /\/(S\d+)\b/.exec(rule.meta?.docs?.url ?? "")?.[1];
    if (key) ids.set(key, [`sonarjs/${name}`]);
  }
  return ids;
}

/**
 * @param {string} id
 * @returns {boolean} Whether this version of the plugins has the rule. ESLint refuses a setup that names an unknown one.
 */
function exists(id) {
  const [plugin, name] = id.split("/");
  return name === undefined ? builtinRules.has(id) : Boolean(plugins[plugin]?.rules[name]);
}

/**
 * @param {string} id
 * @returns {boolean} Whether the rule cannot run without type information.
 */
function needsTypes(id) {
  const [plugin, name] = id.split("/");
  return name !== undefined && Boolean(plugins[plugin]?.rules[name]?.meta?.docs?.requiresTypeChecking);
}

/**
 * @param {RuleCheckInput} input
 * @param {string[]} ids ESLint rule ids.
 * @param {boolean|{ allowDefaultProject: string[] }} projectService
 * @returns {ESLint}
 */
function linter({ cwd }, ids, projectService) {
  return new ESLint({
    cwd,
    // The repository's own ESLint setup is code; it is not loaded.
    overrideConfigFile: true,
    ignore: false,
    overrideConfig: /** @type {any} */ ({
      // ESLint reads only .js files unless the pattern names the extension.
      files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
      plugins,
      // A comment that switches a rule off is not a fix.
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
      languageOptions: {
        parser,
        parserOptions: { projectService, tsconfigRootDir: cwd, ecmaFeatures: { jsx: true } }
      },
      rules: Object.fromEntries(ids.map((id) => [id, "error"]))
    })
  });
}

/**
 * @param {ESLint} eslint
 * @param {string} source
 * @param {string} file
 * @returns {Promise<import("eslint").Linter.LintMessage[]>}
 * @throws {Error} When the file cannot be parsed.
 */
async function messagesOf(eslint, source, file) {
  const [result] = await eslint.lintText(source, { filePath: file });
  const fatal = result?.messages.find((message) => message.fatal);
  if (fatal) throw new Error(fatal.message);
  // ESLint answers with a warning, not an error, when it skips a file. No report must not look like no issue.
  const skipped = result?.messages.find((message) => message.ruleId === null && message.message.startsWith("File ignored"));
  if (!result || skipped) throw new Error(`ESLint did not check ${file}: ${skipped?.message ?? "no result"}`);
  return result.messages;
}

/**
 * Tries with the project's types, then with types for a file outside every tsconfig, then without.
 * @param {RuleCheckInput} input
 * @param {string[]} ids
 * @returns {Promise<{ ran: Set<string>, before: import("eslint").Linter.LintMessage[], after: import("eslint").Linter.LintMessage[] }>}
 */
async function lintBoth(input, ids) {
  const attempts = [
    { projectService: true, use: ids },
    { projectService: { allowDefaultProject: [input.file] }, use: ids },
    { projectService: false, use: ids.filter((id) => !needsTypes(id)) }
  ];
  for (const [index, { projectService, use }] of attempts.entries()) {
    try {
      // The parser keeps one project service per process, with the options of its first use.
      parser.clearCaches();
      const eslint = linter(input, use, projectService);
      const before = await messagesOf(eslint, input.before, input.file);
      return { ran: new Set(use), before, after: await messagesOf(eslint, input.after, input.file) };
    } catch (error) {
      const isLast = index === attempts.length - 1;
      if (isLast || !NEEDS_PROJECT.test(String(/** @type {Error} */ (error).message))) throw error;
    }
  }
  throw new Error("unreachable");
}

/**
 * @param {RuleCheckInput} input
 * @returns {Promise<RuleReports>}
 */
export async function checkRules(input) {
  const known = await loadRuleIds();
  const ids = [...new Set(input.rules.flatMap((rule) => known.get(rule) ?? []))].filter(exists);
  const { ran, before, after } = ids.length > 0 ? await lintBoth(input, ids) : { ran: new Set(), before: [], after: [] };
  /** @type {RuleReports} */
  const reports = {};
  for (const rule of input.rules) {
    const own = known.get(rule) ?? [];
    const usable = own.length > 0 && own.every((id) => ran.has(id));
    /** @param {import("eslint").Linter.LintMessage[]} messages */
    const lines = (messages) => messages.filter((message) => own.includes(message.ruleId ?? "")).map((message) => message.line);
    reports[rule] = usable ? { before: lines(before), after: lines(after) } : null;
  }
  return reports;
}

if (import.meta.main ?? process.argv[1]?.endsWith("ruleCheckCli.js")) {
  try {
    process.stdout.write(JSON.stringify(await checkRules(JSON.parse(await text(process.stdin)))));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
