// @ts-check
import { createPool } from "../../src/shared/db.js";
import { migrate } from "../../src/shared/migrate.js";

/**
 * Test support, not a test: a private, migrated PostgreSQL database, so a test that lists every
 * running job or every online worker never sees rows of tests running in other processes. A schema
 * of its own would not do: Omega's run store always uses the schema "public". The user of the test
 * database must be allowed to create databases.
 * @param {string} databaseUrl The shared test database.
 * @param {string} prefix Database name prefix.
 * @returns {Promise<{ pool: import("pg").Pool, url: string, drop: () => Promise<void> }>}
 */
export async function createIsolatedDatabase(databaseUrl, prefix) {
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  const admin = createPool(databaseUrl);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString());
  await migrate(pool);
  return {
    pool,
    url: url.toString(),
    drop: async () => {
      await pool.end();
      // Processes of the test may still be closing their connections.
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  };
}
