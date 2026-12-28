#!/usr/bin/env node
// @ts-check
// Stand-in for SonarQube's scanner in tests (set SONAR_SCANNER_BIN to it). It writes the report file
// the real one writes. Its answers come from files beside the scanned folder, because the scanner
// gets no variables of ours:
//   ../fake-scanner.jsonl   gets one JSON line per call: { argv, cwd, token, branch }
//   ../fake-scanner-error   when it exists, its text is printed and the scan fails
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
appendFileSync("../fake-scanner.jsonl", `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), token: process.env.SONAR_TOKEN ?? null, branch })}\n`);
if (existsSync("../fake-scanner-error")) {
  process.stderr.write(readFileSync("../fake-scanner-error", "utf8"));
  process.exit(1);
}
const revision = process.argv.find((arg) => arg.startsWith("-Dsonar.scm.revision="))?.split("=")[1];
mkdirSync(".scannerwork", { recursive: true });
writeFileSync(".scannerwork/report-task.txt", `projectKey=p\nceTaskId=ce-${revision}\nceTaskUrl=https://sonar.test/ce\n`);
