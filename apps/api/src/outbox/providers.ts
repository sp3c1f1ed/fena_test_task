import type { Currency } from '@fena/shared';
import type { Database } from '../db/database';

/** A failure worth retrying (provider down, rate limited, timeout). */
export class TransientError extends Error {
  override name = 'TransientError';
}

export interface EmailMessage {
  /** Sent to the provider so a resend after a crash is deduplicated on its side. */
  idempotencyKey: string;
  to: string;
  subject: string;
  body: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export interface RefundRequest {
  idempotencyKey: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
}

export interface RefundProvider {
  refund(request: RefundRequest): Promise<void>;
}

export interface Providers {
  email: EmailProvider;
  refund: RefundProvider;
}

/**
 * Local stand-in for an email service (production: SES, Postmark, …). Fails at random with
 * `failureRate`; on success "delivers" into the `sent_emails` table, which the order page shows.
 * Like real providers, it ignores a repeated idempotency key.
 */
export class SimulatedEmailProvider implements EmailProvider {
  constructor(
    private readonly db: Database,
    private readonly failureRate: number,
    private readonly random: () => number = Math.random,
  ) {}

  async send(m: EmailMessage): Promise<void> {
    if (this.random() < this.failureRate) {
      throw new TransientError('Simulated provider error: 451 temporary failure, try again later');
    }
    await this.db
      .insertInto('sent_emails')
      .values({
        idempotency_key: m.idempotencyKey,
        to_address: m.to,
        subject: m.subject,
        body: m.body,
      })
      .onConflict((oc) => oc.column('idempotency_key').doNothing())
      .execute();
  }
}

/** Local stand-in for the payment provider's refund API. */
export class SimulatedRefundProvider implements RefundProvider {
  constructor(
    private readonly failureRate: number,
    private readonly random: () => number = Math.random,
  ) {}

  async refund(_request: RefundRequest): Promise<void> {
    if (this.random() < this.failureRate) {
      throw new TransientError('Simulated refund provider error: 503 service unavailable');
    }
  }
}
