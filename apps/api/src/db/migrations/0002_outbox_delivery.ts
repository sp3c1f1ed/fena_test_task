import { sql, type Kysely } from 'kysely';

/**
 * Outbox delivery.
 *  - lease_token: set when a worker claims a row; results are written only by the token holder,
 *    so a worker whose lease expired cannot overwrite the work of the worker that took over.
 *  - sent_emails: the simulated email provider's mailbox. Its unique idempotency_key is the
 *    provider-side deduplication real providers offer: a resend after a crash is a no-op.
 *  - orders.refund_idempotency_key: the key of the request that started the refund.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE outbox ADD COLUMN lease_token uuid;
    ALTER TABLE orders ADD COLUMN refund_idempotency_key text;

    CREATE TABLE sent_emails (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      idempotency_key  text NOT NULL UNIQUE,
      to_address       text NOT NULL,
      subject          text NOT NULL,
      body             text NOT NULL,
      sent_at          timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE sent_emails;
    ALTER TABLE orders DROP COLUMN refund_idempotency_key;
    ALTER TABLE outbox DROP COLUMN lease_token;
  `.execute(db);
}
