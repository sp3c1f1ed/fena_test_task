import type { Logger } from 'pino';
import type { Config } from '../config';
import type { Database } from '../db/database';
import { expireOverdueOrders } from '../orders/transitions';
import type { Providers } from '../outbox/providers';
import { relayOnce, type RelaySettings } from '../outbox/relay';
import type { Job } from './runner';

/**
 * The deadline is a column, so nothing is lost on restart and any number of
 * workers can run this concurrently; `FOR UPDATE SKIP LOCKED` hands each order to one worker.
 */
export function expireOrdersJob(
  db: Database,
  config: Pick<Config, 'EXPIRY_SWEEP_MS'>,
  log: Logger,
): Job {
  return {
    name: 'expire-orders',
    intervalMs: config.EXPIRY_SWEEP_MS,
    async run() {
      const expired = await expireOverdueOrders(db);
      if (expired > 0) log.info({ expired }, 'expired unpaid orders');
    },
  };
}

/** Delivers confirmation emails and refunds from the outbox. Safe on many workers. */
export function outboxRelayJob(
  db: Database,
  config: Pick<
    Config,
    'OUTBOX_POLL_MS' | 'OUTBOX_LEASE_MS' | 'OUTBOX_RETRY_BASE_MS' | 'EMAIL_MAX_ATTEMPTS'
  >,
  providers: Providers,
  log: Logger,
): Job {
  const settings: RelaySettings = {
    leaseMs: config.OUTBOX_LEASE_MS,
    retryBaseMs: config.OUTBOX_RETRY_BASE_MS,
    emailMaxAttempts: config.EMAIL_MAX_ATTEMPTS,
    batchSize: 20,
  };
  return {
    name: 'outbox-relay',
    intervalMs: config.OUTBOX_POLL_MS,
    async run() {
      // Keep draining while full batches come back, so a backlog clears without waiting a tick.
      while ((await relayOnce(db, providers, settings, log)) === settings.batchSize) {
        /* next batch */
      }
    },
  };
}
