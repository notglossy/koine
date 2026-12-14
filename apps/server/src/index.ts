/**
 * Process entry point: wait for Postgres, apply the schema, listen.
 */
import { buildApp } from './app.js';
import { migrate, sql } from './db.js';
import { env } from './env.js';

/** Postgres may still be starting when the container boots. */
async function waitForDatabase(attempts = 30): Promise<void> {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      if (i === attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function main(): Promise<void> {
  await waitForDatabase();
  await migrate();

  const app = await buildApp();
  await app.listen({ host: '0.0.0.0', port: env.PORT });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`received ${signal}, shutting down`);
    await app.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
