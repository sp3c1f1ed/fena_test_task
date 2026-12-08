import { sql } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { Database } from './database';
import * as m0001 from './migrations/0001_init';
import * as m0002 from './migrations/0002_outbox_delivery';

/**
 * Migrations are registered explicitly instead of read from disk: no dynamic imports,
 * no Windows path issues, and the list is checked by the type checker.
 */
const migrations: Record<string, Migration> = {
  '0001_init': m0001,
  '0002_outbox_delivery': m0002,
};

const provider: MigrationProvider = { getMigrations: async () => migrations };

export async function migrateToLatest(db: Database): Promise<string[]> {
  const migrator = new Migrator({ db, provider });
  const { error, results } = await migrator.migrateToLatest();
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

/** Drops everything in the public schema. Local and test use only. */
export async function dropAll(db: Database): Promise<void> {
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`.execute(db);
}
