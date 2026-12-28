import { config } from './config.js';
import { createDatabase } from './db/index.js';
import { buildApp } from './app.js';

async function main() {
  const { db } = createDatabase(config.databasePath);
  const { app, mirror } = await buildApp(db);

  // Shifts run on the server; this only follows them, and catches up with what happened meanwhile
  await mirror.closeLocalShifts();
  mirror.start();

  await app.listen({ port: config.port, host: config.host });
  console.info(`Vigilante server listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
