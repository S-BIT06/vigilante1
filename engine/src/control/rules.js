// @ts-check
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isSupportedLanguage, toBareRuleKey } from "../shared/sonar.js";

export const DEFAULT_RULES_PATH = fileURLToPath(new URL("../../config/rules.json", import.meta.url));

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

/**
 * @param {unknown} value
 * @returns {value is string[]}
 */
function isBareKeyList(value) {
  return isStringList(value) && value.every((key) => !key.includes(":"));
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isNeedsHumanMap(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(([rule, words]) => !rule.includes(":") && isStringList(words));
}

/**
 * Reads config/rules.json. Rules are bare keys ("S3504"); the Sonar client adds the "javascript:" prefix.
 * @param {string} [filePath]
 * @returns {Promise<import("./safety.js").Rules>}
 */
export async function loadRules(filePath = DEFAULT_RULES_PATH) {
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  if (!isBareKeyList(parsed.allow) || !isBareKeyList(parsed.deny) || !isNeedsHumanMap(parsed.needsHuman)) {
    throw new Error(`Invalid rules file ${filePath}: expected allow, deny and needsHuman with bare rule keys`);
  }
  if (parsed.allowSecondaryReliability !== undefined && !isBareKeyList(parsed.allowSecondaryReliability)) {
    throw new Error(`Invalid rules file ${filePath}: expected allowSecondaryReliability with bare rule keys`);
  }
  if (parsed.allowUntested !== undefined && typeof parsed.allowUntested !== "boolean") {
    throw new Error(`Invalid rules file ${filePath}: expected allowUntested to be true or false`);
  }
  /** @type {import("./safety.js").Rules} */
  const result = { allow: parsed.allow, deny: parsed.deny, needsHuman: parsed.needsHuman };
  if (parsed.allowSecondaryReliability !== undefined) {
    result.allowSecondaryReliability = parsed.allowSecondaryReliability;
  }
  if (parsed.allowUntested !== undefined) result.allowUntested = parsed.allowUntested;
  return Object.freeze(result);
}

/**
 * The rules of one job: the list picked in the app replaces the default allow list. The deny list
 * and the messages that need a human always stay, so the app can never switch them off.
 * @param {import("./safety.js").Rules} rules The defaults of config/rules.json.
 * @param {unknown} answers The job's answers; `allowedRules` holds bare or full rule keys.
 * @returns {import("./safety.js").Rules}
 */
export function rulesForJob(rules, answers) {
  const { allowedRules } = /** @type {Record<string, unknown>} */ (answers ?? {});
  if (!isStringList(allowedRules) || allowedRules.length === 0) return rules;
  const allow = [...new Set(allowedRules.filter(isSupportedLanguage).map(toBareRuleKey))];
  return Object.freeze({ ...rules, allow });
}
