// @ts-check

/**
 * Small SonarQube Cloud client. The token goes in an Authorization header, never in the URL, and
 * error messages carry only the status and the endpoint path.
 */

/**
 * @typedef {Object} SonarIssue
 * @property {string} key
 * @property {string} rule Full rule key, for example "javascript:S3504".
 * @property {string} component "<projectKey>:<path>".
 * @property {string} [project]
 * @property {number} [line]
 * @property {string} message
 * @property {string} [severity]
 * @property {Array<{ softwareQuality: string, severity: string }>} [impacts]
 */

/**
 * @typedef {Object} SonarClientOptions
 * @property {string} hostUrl
 * @property {string} token
 * @property {string} [organization] Sent as the organization parameter when set.
 * @property {typeof fetch} [fetch]
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/**
 * @typedef {Object} SearchIssuesArgs
 * @property {string} projectKey
 * @property {string} [branch]
 * @property {number|string} [pullRequest] Read the issues of a pull request analysis instead: only the ones it adds.
 * @property {string[]} [rules] Bare rule keys such as "S3504".
 * @property {string[]} [components] File component keys.
 * @property {string[]} [impactSoftwareQualities] For example ["MAINTAINABILITY"].
 * @property {string[]} [impactSeverities] For example ["LOW", "MEDIUM"].
 * @property {boolean} [resolved] Defaults to false (open issues only).
 */

export const RULE_REPOSITORY = "javascript";
const AUTOMATIC_ANALYSIS_SETTING = "sonar.autoscan.enabled";
/** The analyser behind both languages is the same, and so are its rule numbers: S1128 exists in each. */
export const RULE_REPOSITORIES = Object.freeze(["javascript", "typescript"]);
export const PAGE_SIZE = 500;
export const MAX_ATTEMPTS = 5;
export const BASE_DELAY_MS = 1000;
// SonarQube refuses to page past 10,000 results.
const MAX_RESULTS = 10_000;

/**
 * Drops trailing slashes with a scan, since a regex such as /\/+$/ backtracks badly on long runs.
 * @param {string} url
 * @returns {string}
 */
export function trimTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/**
 * @param {string} rule A bare key ("S3504") or a full key ("javascript:S3504").
 * @returns {string} The full key.
 */
export function toSonarRuleKey(rule) {
  return rule.includes(":") ? rule : `${RULE_REPOSITORY}:${rule}`;
}

/**
 * @param {string} rule A bare key or a full key.
 * @returns {string[]} The full keys to search for: a bare key means the rule in JavaScript and in TypeScript.
 */
export function toSearchRuleKeys(rule) {
  return rule.includes(":") ? [rule] : RULE_REPOSITORIES.map((repository) => `${repository}:${rule}`);
}

/**
 * @param {string} rule A bare key counts as supported.
 * @returns {boolean} Whether the rule is about JavaScript or TypeScript, the languages Vigilante fixes.
 */
export function isSupportedLanguage(rule) {
  return !rule.includes(":") || RULE_REPOSITORIES.includes(rule.slice(0, rule.indexOf(":")));
}

/**
 * @param {string} rule A bare key or a full key.
 * @returns {string} The bare key, for example "S3504".
 */
export function toBareRuleKey(rule) {
  const colon = rule.indexOf(":");
  return colon === -1 ? rule : rule.slice(colon + 1);
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {number} status
 * @returns {boolean}
 */
function isRetryable(status) {
  return status === 429 || status >= 500;
}

/**
 * Error raised for a failed request. It holds the status and the endpoint, nothing else.
 */
export class SonarError extends Error {
  /**
   * @param {string} message
   * @param {{ status: number, endpoint: string }} details
   */
  constructor(message, { status, endpoint }) {
    super(message);
    this.name = "SonarError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

/**
 * @param {Record<string, string | number | boolean | string[] | undefined>} params
 * @returns {URLSearchParams}
 */
function toSearchParams(params) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length > 0) search.set(name, value.join(","));
      continue;
    }
    search.set(name, String(value));
  }
  return search;
}

/**
 * @param {SonarClientOptions} options
 */
export function createSonarClient({
  hostUrl,
  token,
  organization,
  fetch: fetchImpl = globalThis.fetch,
  sleep = realSleep
}) {
  const baseUrl = trimTrailingSlashes(hostUrl);
  /** @type {Map<string, Promise<{ name: string }>>} */
  const ruleCache = new Map();

  /**
   * Sends one GET with retries on 429 and 5xx: waits 1s, 2s, 4s, 8s between at most 5 tries.
   * @param {string} endpoint Path such as "/api/issues/search".
   * @param {Record<string, string | number | boolean | string[] | undefined>} params
   * @returns {Promise<any>}
   */
  async function get(endpoint, params) {
    const url = `${baseUrl}${endpoint}?${toSearchParams(params)}`;
    for (let attempt = 1; ; attempt++) {
      const response = await send(url, endpoint);
      if (response.ok) return response.json();
      if (!isRetryable(response.status) || attempt === MAX_ATTEMPTS) {
        throw new SonarError(`SonarQube request failed: ${response.status} ${endpoint}`, {
          status: response.status,
          endpoint
        });
      }
      await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }

  /**
   * @param {string} url
   * @param {string} endpoint
   * @returns {Promise<Response>}
   */
  async function send(url, endpoint) {
    try {
      return await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    } catch {
      // The cause can quote the URL, so it is dropped on purpose.
      throw new SonarError(`SonarQube request failed: network error ${endpoint}`, { status: 0, endpoint });
    }
  }

  /**
   * Reads every page of open issues.
   * @param {SearchIssuesArgs} args
   * @returns {Promise<SonarIssue[]>} Issues in API order, each key once.
   */
  async function searchIssues({
    projectKey,
    branch,
    pullRequest,
    rules,
    components,
    impactSoftwareQualities,
    impactSeverities,
    resolved = false
  }) {
    /** @type {Map<string, SonarIssue>} */
    const byKey = new Map();
    for (let page = 1; ; page++) {
      const body = await get("/api/issues/search", {
        projects: projectKey,
        organization,
        branch,
        pullRequest,
        rules: rules?.flatMap(toSearchRuleKeys),
        components,
        impactSoftwareQualities,
        impactSeverities,
        resolved,
        p: page,
        ps: PAGE_SIZE
      });
      const issues = body.issues ?? [];
      for (const issue of issues) byKey.set(issue.key, issue);
      const total = body.paging?.total ?? body.total ?? 0;
      if (issues.length === 0 || byKey.size >= total) return [...byKey.values()];
      if (page * PAGE_SIZE >= MAX_RESULTS) {
        throw new Error(`More than ${MAX_RESULTS} issues match; narrow the search`);
      }
    }
  }

  /**
   * @param {string} key Bare or full rule key.
   * @returns {Promise<{ name: string }>} Cached for the life of this client.
   */
  function getRule(key) {
    const ruleKey = toSonarRuleKey(key);
    const cached = ruleCache.get(ruleKey);
    if (cached !== undefined) return cached;
    const lookup = get("/api/rules/show", { key: ruleKey, organization }).then((body) => ({ name: body.rule.name }));
    ruleCache.set(ruleKey, lookup);
    // A failed lookup must not stay cached, or every later call would fail the same way.
    lookup.catch(() => ruleCache.delete(ruleKey));
    return lookup;
  }

  /**
   * @param {{ projectKey: string, branch?: string }} args
   * @returns {Promise<Array<{ key: string, date: string, revision?: string }>>} Newest first.
   */
  async function projectAnalyses({ projectKey, branch }) {
    const body = await get("/api/project_analyses/search", { project: projectKey, branch, ps: 100 });
    return body.analyses ?? [];
  }

  /**
   * @param {{ projectKey: string, branch?: string, pullRequest?: number|string }} args
   * @returns {Promise<{ status: string, conditions?: any[] }>}
   */
  async function qualityGateStatus({ projectKey, branch, pullRequest }) {
    const body = await get("/api/qualitygates/project_status", { projectKey, branch, pullRequest });
    return body.projectStatus;
  }

  /**
   * Background tasks (analysis reports) of a project. The response does not name a revision, so a
   * caller matches a task to a push by branch and submission time.
   * @param {{ component: string, status?: string[], minSubmittedAt?: string }} args component is the
   *   project key; status is for example ["FAILED"]; minSubmittedAt is a date-time such as "2026-12-20T10:00:00+0000".
   * @returns {Promise<Array<{ id: string, status: string, branch?: string, analysisId?: string, submittedAt?: string }>>} Newest first.
   */
  async function ceActivity({ component, status, minSubmittedAt }) {
    const body = await get("/api/ce/activity", { component, status, minSubmittedAt });
    return body.tasks ?? [];
  }

  /**
   * One background task, by the id the scanner prints when it has uploaded its report.
   * @param {string} id
   * @returns {Promise<{ id: string, status: string, analysisId?: string, errorMessage?: string }>} status is PENDING, IN_PROGRESS, SUCCESS, FAILED or CANCELED.
   */
  async function ceTask(id) {
    return (await get("/api/ce/task", { id })).task;
  }

  /**
   * @param {string} projectKey
   * @returns {Promise<Array<{ key: string, branch?: string, analysisDate?: string, commit?: { sha?: string } }>>} The analysed pull requests of a project.
   */
  async function pullRequests(projectKey) {
    return (await get("/api/project_pull_requests/list", { project: projectKey })).pullRequests ?? [];
  }

  /**
   * @param {string} projectKey
   * @returns {Promise<string|null>} The name of the project's main branch in SonarQube.
   */
  async function mainBranch(projectKey) {
    const body = await get("/api/project_branches/list", { project: projectKey });
    return (body.branches ?? []).find((/** @type {any} */ branch) => branch.isMain)?.name ?? null;
  }

  /**
   * Whether SonarQube Cloud scans the project itself ("Automatic Analysis"). It then refuses every other scan.
   * @param {string} projectKey
   * @returns {Promise<boolean>} False too when SonarQube does not say, for example to a token that may not read settings.
   */
  async function scansItself(projectKey) {
    try {
      const body = await get("/api/settings/values", { component: projectKey, keys: AUTOMATIC_ANALYSIS_SETTING });
      return (body.settings ?? []).some((/** @type {any} */ setting) => setting.key === AUTOMATIC_ANALYSIS_SETTING && String(setting.value) === "true");
    } catch (error) {
      if (error instanceof SonarError && error.status >= 400 && error.status < 500) return false;
      throw error;
    }
  }

  /**
   * @returns {Promise<boolean>} Whether SonarQube accepts the token.
   */
  async function validateToken() {
    try {
      const body = await get("/api/authentication/validate", {});
      return body.valid === true;
    } catch (error) {
      if (error instanceof SonarError && (error.status === 401 || error.status === 403)) return false;
      throw error;
    }
  }

  /**
   * @param {string} projectKey
   * @returns {Promise<boolean>} Whether the token can see the project.
   */
  async function projectExists(projectKey) {
    try {
      await get("/api/components/show", { component: projectKey, organization });
      return true;
    } catch (error) {
      if (error instanceof SonarError && error.status === 404) return false;
      throw error;
    }
  }

  return {
    searchIssues,
    getRule,
    projectAnalyses,
    qualityGateStatus,
    scansItself,
    ceActivity,
    ceTask,
    pullRequests,
    mainBranch,
    validateToken,
    projectExists
  };
}
