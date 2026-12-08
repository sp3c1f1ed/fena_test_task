import pg from 'pg';
import { loadConfig } from '../src/config';
import { createDatabase } from '../src/db/database';
import { dropAll, migrateToLatest } from '../src/db/migrate';

/** Creates the test database if needed and rebuilds its schema once per test run. */
export default async function setup() {
  const url = new URL(loadConfig().TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(`Cannot reach Postgres at ${url.host}. Is it running? (docker compose up -d)`, {
      cause: err,
    });
  }
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  const db = createDatabase(url.toString(), 1);
  await dropAll(db);
  await migrateToLatest(db);
  await db.destroy();
}
