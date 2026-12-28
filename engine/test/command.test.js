// @ts-check
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { tmpdir } from "node:os";
import { failureLines, installEnv, runCommand, strippedEnv } from "../src/worker/command.js";

const env = { PATH: process.env.PATH ?? "" };

describe("worker/command environment", () => {
  it("strippedEnv keeps PATH, HOME, LANG, TZ and harmless NODE_* names only", () => {
    const kept = strippedEnv({
      PATH: "/bin", HOME: "/h", LANG: "C", TZ: "UTC", NODE_ENV: "test", NODE_OPTIONS: "--no-warnings",
      NODE_AUTH_TOKEN: "t", NODE_SECRET_THING: "s", GITHUB_TOKEN: "g", SONAR_TOKEN: "s", DATABASE_URL: "d", ENCRYPTION_MASTER_KEY: "k", USER: "u"
    });
    assert.deepEqual(kept, { PATH: "/bin", HOME: "/h", LANG: "C", TZ: "UTC", NODE_ENV: "test", NODE_OPTIONS: "--no-warnings" });
  });

  it("installEnv adds only the proxy, and keeps corepack from asking questions", () => {
    assert.deepEqual(installEnv({ PATH: "/bin", HTTPS_PROXY: "http://p", GITHUB_TOKEN: "g" }), { PATH: "/bin", HTTPS_PROXY: "http://p", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" });
  });
});

describe("worker/command failureLines", () => {
  it("starts at the failing summary, drops blank lines and masks secrets", () => {
    assert.equal(failureLines("ok\n\n  2 failing\n\n  1) a\n\n  2) b tok-xyz\n", ["tok-xyz"]), "  2 failing\n  1) a\n  2) b [REDACTED]");
    assert.equal(failureLines("line1\nline2\nline3", [], 2), "line1\nline2");
  });
});

describe("worker/command runCommand", () => {
  it("returns the exit code and the output, in the given folder with only the given environment", async () => {
    const ok = await runCommand({ command: 'pwd; echo "[$SECRET_THING]"; echo oops 1>&2', cwd: tmpdir(), env, timeoutMs: 10_000 });
    assert.deepEqual([ok.exitCode, ok.timedOut], [0, false]);
    assert.match(ok.output, /\[\]/);
    assert.match(ok.output, /oops/);
    assert.equal((await runCommand({ command: "exit 3", cwd: tmpdir(), env, timeoutMs: 10_000 })).exitCode, 3);
  });

  it("kills the whole process group on timeout, even a command that ignores SIGTERM", async () => {
    const started = Date.now();
    const result = await runCommand({ command: "trap '' TERM; sleep 30 & wait", cwd: tmpdir(), env, timeoutMs: 200, killGraceMs: 200 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 10_000);
  });

  it("runs at a low priority, so the database and the control process keep working beside it", async () => {
    const run = await runCommand({ command: `"${process.execPath}" -p "os.getPriority()"`, cwd: process.cwd(), env: { PATH: process.env.PATH }, timeoutMs: 20_000 });
    assert.equal(Number(run.output), Math.min(os.getPriority() + 10, 19));
  });

  it("reports a folder that does not exist as a failed run", async () => {
    const result = await runCommand({ command: "true", cwd: "/no/such/folder/anywhere", env: {}, timeoutMs: 1000 });
    assert.equal(result.exitCode, null);
    assert.match(result.output, /could not start the command/);
  });
});
