// @ts-check
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRules, rulesForJob } from "../src/control/rules.js";

describe("control/rules loadRules", () => {
  /** @type {string} */
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "rules-"));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * @param {string} name
   * @param {unknown} content
   * @returns {Promise<string>}
   */
  async function write(name, content) {
    const file = path.join(dir, name);
    await writeFile(file, JSON.stringify(content));
    return file;
  }

  it("reads a valid file and freezes the result", async () => {
    const file = await write("ok.json", { allow: ["S1"], deny: [], needsHuman: { S2: ["word"] } });
    const rules = await loadRules(file);
    assert.deepEqual(rules, { allow: ["S1"], deny: [], needsHuman: { S2: ["word"] } });
    assert.ok(Object.isFrozen(rules));
  });

  it("rejects prefixed rule keys", async () => {
    const file = await write("prefixed.json", { allow: ["javascript:S1"], deny: [], needsHuman: {} });
    await assert.rejects(loadRules(file), /bare rule keys/);
  });

  it("rejects missing or malformed sections", async () => {
    const cases = [
      { deny: [], needsHuman: {} },
      { allow: [], deny: "S1", needsHuman: {} },
      { allow: [], deny: [], needsHuman: [] },
      { allow: [], deny: [], needsHuman: null },
      { allow: [], deny: [], needsHuman: { "javascript:S2": ["word"] } },
      { allow: [], deny: [], needsHuman: { S2: "word" } },
      { allow: [""], deny: [], needsHuman: {} },
      { allow: [], deny: [], needsHuman: {}, allowUntested: "yes" }
    ];
    for (const [index, content] of cases.entries()) {
      const file = await write(`bad-${index}.json`, content);
      await assert.rejects(loadRules(file), /Invalid rules file/, `case ${index}`);
    }
  });
});

describe("control/rules rulesForJob", () => {
  it("ships nine default rules, and fixes files without tests", async () => {
    const rules = await loadRules();
    assert.equal(rules.allow.length, 9);
    assert.equal(rules.allowUntested, true);
    assert.deepEqual(rules.allow.filter((rule) => rules.deny.includes(rule)), []);
  });

  it("uses the list picked in the app, without its prefixes and other languages", async () => {
    const rules = await loadRules();
    const job = rulesForJob(rules, { allowedRules: ["S3504", "typescript:S1128", "javascript:S3504", "python:S1481"] });
    assert.deepEqual(job.allow, ["S3504", "S1128"]);
    assert.deepEqual([job.deny, job.needsHuman, job.allowUntested], [rules.deny, rules.needsHuman, true], "the safety lists stay");
  });

  it("keeps the defaults when the job names no rules", async () => {
    const rules = await loadRules();
    for (const answers of [null, {}, { allowedRules: [] }, { allowedRules: "S1" }]) assert.equal(rulesForJob(rules, answers), rules);
  });
});
