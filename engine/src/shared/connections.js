// @ts-check
import path from "node:path";
import { MAX_OPEN_PRS } from "./config.js";
import { decryptSecret } from "./secretBox.js";

/**
 * Repositories connected in the app (table `connections`), and the configuration of one job: the
 * process's own settings with the repository, branch and keys of the job's connection put in.
 */

/**
 * @typedef {Object} ConnectionRow
 * @property {string} repo "owner/name".
 * @property {string} branch
 * @property {string} sonar_project_key
 * @property {string} sonar_organization
 * @property {import("./secretBox.js").SecretBlob} github_token
 * @property {import("./secretBox.js").SecretBlob} sonar_token
 */

/**
 * @param {import("./db.js").Queryable} pool
 * @param {string} repo
 * @returns {Promise<ConnectionRow|null>}
 */
export async function getConnection(pool, repo) {
  const { rows } = await pool.query("SELECT * FROM connections WHERE repo = $1", [repo]);
  return rows[0] ?? null;
}

/**
 * @param {string} repo
 * @returns {string} A folder name for the repository, for example "sbit__shop". Owners cannot hold "_", so two repositories never share one.
 */
export function repoSlug(repo) {
  return repo.replace("/", "__").toLowerCase();
}

/**
 * @param {unknown} asked `maxOpenPrs` of the job's answers.
 * @param {number} fallback
 * @returns {number}
 */
function openPrLimit(asked, fallback) {
  const wanted = Number(asked);
  return Number.isInteger(wanted) && wanted > 0 ? Math.min(wanted, MAX_OPEN_PRS) : fallback;
}

/**
 * The configuration for one job. Without a connection the process's own GITHUB_REPO settings are
 * used, and only for that repository, so a job can never run with another repository's keys.
 * @param {import("./config.js").Config} config
 * @param {Pick<import("./db.js").JobRow, "repo"|"answers">} job
 * @param {ConnectionRow|null} connection
 * @returns {import("./config.js").Config}
 */
export function configForJob(config, job, connection) {
  const maxOpenPrs = openPrLimit(job.answers?.maxOpenPrs, config.github.maxOpenPrs);
  if (!connection) {
    if (config.github.targetRepo !== job.repo) {
      throw new Error(`${job.repo} is not connected: connect it in the app, then start the shift again`);
    }
    return Object.freeze({ ...config, github: Object.freeze({ ...config.github, maxOpenPrs }) });
  }
  if (!config.encryptionKey) {
    throw new Error("Missing required configuration: ENCRYPTION_MASTER_KEY (it reads the keys saved for connected repositories)");
  }
  const branch = typeof job.answers?.branch === "string" && job.answers.branch ? job.answers.branch : connection.branch;
  return Object.freeze({
    ...config,
    sonar: Object.freeze({
      ...config.sonar,
      token: decryptSecret(connection.sonar_token, config.encryptionKey),
      organization: connection.sonar_organization,
      targetProjectKey: connection.sonar_project_key
    }),
    github: Object.freeze({
      ...config.github,
      token: decryptSecret(connection.github_token, config.encryptionKey),
      targetRepo: connection.repo,
      owner: "",
      baseBranch: branch,
      maxOpenPrs
    }),
    // Each process has its own clone, so the control process can never move files under a worker.
    targetRepoDir: path.join(config.checkoutsDir, repoSlug(connection.repo), config.workerId, "repo"),
    managedCheckout: true
  });
}

/**
 * @param {import("./db.js").Queryable} pool
 * @param {import("./config.js").Config} config
 * @param {Pick<import("./db.js").JobRow, "repo"|"answers">} job
 * @returns {Promise<import("./config.js").Config>}
 */
export async function loadJobConfig(pool, config, job) {
  return configForJob(config, job, await getConnection(pool, job.repo));
}
