import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { IdempotencyKey } from '@fena/shared';
import { AppError, unprocessable } from './errors';

export function requireIdempotencyKey(req: FastifyRequest): string {
  const parsed = IdempotencyKey.safeParse(req.headers['idempotency-key']);
  if (!parsed.success) {
    throw new AppError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send an Idempotency-Key header (8–128 characters), the same one when retrying.',
    );
  }
  return parsed.data;
}

/** Stable hash of the normalised request, to detect a key reused for a different request. */
export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function assertSameRequest(storedHash: string, hash: string) {
  if (storedHash !== hash) {
    throw unprocessable(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request.',
    );
  }
}
