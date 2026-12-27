// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { judge, runRuleCheck } from "../src/worker/ruleCheck.js";
import { withFiles } from "./support/tempRepo.js";

const TSCONFIG = { compilerOptions: { strict: true, target: "es2022", module: "nodenext", types: [] }, include: ["src"] };
const BEFORE = `import { join } from "node:path";
import { sep } from "node:path";
import { unused } from "./other.js";
var legacy = 1;
export function f(user: { name?: { first: string } } | undefined, text: string) {
  const never = 1;
  let wasted = 2;
  wasted = 3;
  const cast = text as string;
  const first = user && user.name;
  if (text.indexOf("a") === 0) return parseInt(text, 10);
  return [join, sep, legacy, cast, first, wasted];
}
export default { a: 1 };
`;

/** @param {string[]} rules @param {string} after */
const check = (rules, after) =>
  withFiles({ "tsconfig.json": TSCONFIG, "src/a.ts": BEFORE, "src/other.ts": "export const unused = 1;\n" }, (cwd) =>
    runRuleCheck({ cwd, file: "src/a.ts", before: BEFORE, after, rules }, { env: process.env })
  );

describe("worker/ruleCheck with the real rules", () => {
  it("knows every default rule, so a fix of one can be confirmed", async () => {
    const { allow } = JSON.parse(await readFile(new URL("../config/rules.json", import.meta.url), "utf8"));
    const reports = await check(allow, BEFORE);
    assert.deepEqual(Object.keys(reports).filter((rule) => reports[rule] === null), []);
    assert.ok((reports.S3504?.before.length ?? 0) > 0, "var");
    assert.ok((reports.S1128?.before.length ?? 0) > 0, "unused import");
    assert.ok((reports.S4325?.before.length ?? 0) > 0, "a rule that needs the types");
  });

  it("sees a fixed issue disappear, and is not fooled by a comment that switches the rule off", async () => {
    const issues = [{ issue_key: "k", rule: "S3504", line: 4 }];
    const fixed = await check(["S3504"], BEFORE.replace("var legacy", "const legacy"));
    assert.deepEqual(judge(issues, fixed), { fixed: ["k"], unconfirmed: [], remaining: [] });
    const hidden = await check(["S3504"], BEFORE.replace("var legacy", "// eslint-disable-next-line\nvar legacy"));
    assert.equal(judge(issues, hidden).remaining.length, 1);
  });

  it("answers null for a rule it does not have, and fails for a file that does not parse", async () => {
    assert.deepEqual(await check(["S999999"], BEFORE), { S999999: null });
    await assert.rejects(check(["S3504"], "const ="), /The rule check failed/);
  });
});

describe("worker/ruleCheck judge", () => {
  const issues = [
    { issue_key: "a", rule: "S1", line: 10 },
    { issue_key: "b", rule: "S1", line: 40 },
    { issue_key: "c", rule: "S2", line: 5 }
  ];

  it("accepts a fix when the rule reports as many fewer places as there were issues", () => {
    const verdict = judge(issues, { S1: { before: [11, 40, 90], after: [88] }, S2: null });
    assert.deepEqual(verdict, { fixed: ["a", "b"], unconfirmed: ["c"], remaining: [] });
  });

  it("refuses when one place is left, even at another line", () => {
    const verdict = judge(issues, { S1: { before: [10, 40], after: [70] }, S2: { before: [5], after: [] } });
    assert.deepEqual(verdict.fixed, ["c"]);
    assert.match(verdict.remaining[0], /Rule S1 is still reported at line 70/);
  });

  it("confirms nothing the rule never saw", () => {
    assert.deepEqual(judge(issues, {}), { fixed: [], unconfirmed: ["a", "b", "c"], remaining: [] });
  });
});
