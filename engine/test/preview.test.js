// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { previewShift } from "../src/control/preview.js";
import { buildScenario } from "./support/fakeSonar.js";
import { createPrescanFetch } from "./support/fakeSonarPrescan.js";

/**
 * @param {unknown} answers
 * @param {Parameters<typeof createPrescanFetch>[1]} [options]
 */
async function preview(answers, options) {
  const scenario = await buildScenario();
  const { fetch, calls } = createPrescanFetch(scenario, options);
  const result = await previewShift({ sonar: { hostUrl: "https://sonar.test", token: "t", organization: "o", projectKey: scenario.projectKey }, answers, fetch });
  return { result, calls };
}

describe("control/preview", () => {
  it("counts what the Planner would plan", async () => {
    const { result } = await preview({ allowedRules: ["S3504"], excludedFiles: ["lib/excluded.js"] });
    assert.deepEqual([result.analysed, result.found, result.qualifying, result.files.length], [true, 23, 11, 4]);
    const planned = result.files.flatMap(({ issues }) => issues);
    assert.equal(planned.length, 11);
    assert.ok(planned.every(({ key, rule, message, line }) => key && rule === "S3504" && message && Number.isInteger(line)));
    assert.equal(result.unsafeByReason.excluded, 1);
  });

  it("names the switched-off rules when nothing qualifies, so the user can add one", async () => {
    const { result } = await preview({ allowedRules: ["S9999"] });
    assert.deepEqual([result.qualifying, result.files], [0, []]);
    assert.equal(result.notAllowed[0].rule, "S3504");
    assert.ok(result.notAllowed.length <= 5);
    assert.ok(!result.notAllowed.some(({ rule }) => rule === "S3776"), "a denied rule cannot be added");
  });

  it("says when SonarQube has not scanned the repository yet", async () => {
    assert.equal((await preview({}, { analyses: 0 })).result.analysed, false);
  });

  it("says when SonarQube scans the project itself, so the server's scans would be refused", async () => {
    assert.equal((await preview({}, { scansItself: true })).result.scansItself, true);
    assert.equal((await preview({})).result.scansItself, false);
  });
});
