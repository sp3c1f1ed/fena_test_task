import { sql } from 'kysely';
import { loadConfig } from '../src/config';
import { createDatabase, type Database } from '../src/db/database';

export function createTestDatabase(poolSize = 10): Database {
  return createDatabase(loadConfig().TEST_DATABASE_URL, poolSize);
}

export async function truncateAll(db: Database): Promise<void> {
  await sql`TRUNCATE sent_emails, outbox, payment_attempts, order_lines, orders, coupons, products, customers`.execute(
    db,
  );
}
