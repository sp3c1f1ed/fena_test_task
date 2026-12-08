import { buildApp } from './app';
import { loadConfig } from './config';
import { createDatabase } from './db/database';
import { loggerOptions } from './logger';

const config = loadConfig();
const db = createDatabase(config.DATABASE_URL);
const app = buildApp({ db, config }, { logger: loggerOptions(config, 'api') });

async function shutdown(signal: string) {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db.destroy();
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.API_PORT, host: config.API_HOST });
