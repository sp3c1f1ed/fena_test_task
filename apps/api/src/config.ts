import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const envFile = resolve(import.meta.dirname, '../../../.env');
if (existsSync(envFile)) loadDotenv({ path: envFile, quiet: true });

const Bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const Env = z.object({
  DATABASE_URL: z.string().url().default('postgres://fena:fena@localhost:5433/fena'),
  TEST_DATABASE_URL: z.string().url().default('postgres://fena:fena@localhost:5433/fena_test'),
  /** 127.0.0.1 locally; 0.0.0.0 in a container behind a load balancer. */
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  ORDER_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EXPIRY_SWEEP_MS: z.coerce.number().int().positive().default(5000),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(1000),
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.3),
  EMAIL_MAX_ATTEMPTS: z.coerce.number().int().positive().default(6),
  /** First outbox retry delay (emails and refunds); doubles per attempt, capped at 5 minutes. */
  OUTBOX_RETRY_BASE_MS: z.coerce.number().int().positive().default(2000),
  /** Simulated refund provider: probability (0..1) that a refund call fails temporarily. */
  REFUND_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  /** How long a worker owns a claimed outbox row before another worker may take it over. */
  OUTBOX_LEASE_MS: z.coerce.number().int().positive().default(30_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: Bool.default(true),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
