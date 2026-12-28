// @ts-check
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import http from "node:http";
import { parseArgs, promisify } from "node:util";
import { pathToFileURL } from "node:url";

/**
 * Test support, not a test: a small local HTTP server that answers the SonarQube Cloud endpoints the
 * engine uses, for runs that need real processes (the pull-the-plug dry run, the tests with worker
 * processes and the whole path). It is a happy-path SonarQube:
 *   - an uploaded scan has been read, but only once `readyFile` exists;
 *   - main has been analysed at its commit in the local origin repository; with `firstNight` only
 *     after a scan of that commit was uploaded;
 *   - the quality gate is OK; `issues` are open on main and none on a pull request.
 */

const execFileAsync = promisify(execFile);

/**
 * @param {import("node:http").ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

/**
 * @param {string} originDir Bare repository the workers push to.
 * @param {string} branch
 * @returns {Promise<string|null>} The commit of the branch, or null when the branch does not exist.
 */
async function branchRevision(originDir, branch) {
  try {
    const { stdout } = await execFileAsync("git", ["--git-dir", originDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * @param {{ originDir: string, readyFile?: string, firstNight?: boolean, scansItself?: boolean, issues?: any[], onRequest?: (url: URL) => void }} options Read on every
 *   request, so a test that builds a new origin can point the same server at it.
 * @returns {import("node:http").Server} Not listening yet.
 */
export function createFakeSonarServer(options) {
  /** @type {Set<string>} Commits whose scan was uploaded: the fake scanner names its report after the commit. */
  const scanned = new Set();
  return http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    options.onRequest?.(url);
    const isReady = !options.readyFile || existsSync(options.readyFile);
    switch (url.pathname) {
      case "/api/components/show":
        sendJson(response, 200, { component: { key: url.searchParams.get("component"), organization: "fake-org" } });
        return;
      case "/api/project_analyses/search": {
        const revision = await branchRevision(options.originDir, "main");
        const known = revision !== null && (!options.firstNight || scanned.has(revision));
        sendJson(response, 200, { analyses: known ? [{ key: `analysis-${revision.slice(0, 7)}`, date: new Date().toISOString(), revision }] : [] });
        return;
      }
      case "/api/settings/values":
        sendJson(response, 200, { settings: [{ key: "sonar.autoscan.enabled", value: String(options.scansItself ?? false) }] });
        return;
      case "/api/project_branches/list":
        sendJson(response, 200, { branches: [{ name: "main", isMain: true }] });
        return;
      case "/api/ce/task": {
        const id = url.searchParams.get("id") ?? "";
        if (isReady) scanned.add(id.replace("ce-", ""));
        sendJson(response, 200, { task: { id, status: isReady ? "SUCCESS" : "PENDING" } });
        return;
      }
      case "/api/qualitygates/project_status":
        sendJson(response, 200, { projectStatus: { status: "OK", conditions: [] } });
        return;
      case "/api/issues/search": {
        const issues = url.searchParams.has("pullRequest") ? [] : (options.issues ?? []);
        sendJson(response, 200, { total: issues.length, p: 1, ps: 500, paging: { pageIndex: 1, pageSize: 500, total: issues.length }, issues });
        return;
      }
      case "/api/rules/show":
        sendJson(response, 200, { rule: { key: url.searchParams.get("key"), name: "Variables should be declared with let or const" } });
        return;
      default:
        sendJson(response, 404, { errors: [{ msg: `fake sonar: unexpected request ${url.pathname}` }] });
    }
  });
}

/**
 * Listens on a free local port.
 * @param {import("node:http").Server} server
 * @returns {Promise<number>} The port.
 */
export function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(/** @type {import("node:net").AddressInfo} */ (server.address()).port));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: { origin: { type: "string" }, "ready-file": { type: "string" }, "port-file": { type: "string" } }
  });
  if (!values.origin || !values["port-file"]) {
    process.stderr.write("usage: fakeSonarServer.js --origin <bare repo> --port-file <file> [--ready-file <file>]\n");
    process.exit(2);
  }
  const server = createFakeSonarServer({ originDir: values.origin, readyFile: values["ready-file"] });
  const port = await listen(server);
  await writeFile(values["port-file"], String(port));
}
