import { loadConfig } from './config';
import { createDatabase } from './db/database';
import { createLogger } from './logger';
import { SimulatedEmailProvider, SimulatedRefundProvider } from './outbox/providers';
import { expireOrdersJob, outboxRelayJob } from './worker/jobs';
import { startJobs, type Job } from './worker/runner';

const config = loadConfig();
const log = createLogger(config, 'worker');
const db = createDatabase(config.DATABASE_URL, 4);

const providers = {
  email: new SimulatedEmailProvider(db, config.EMAIL_FAILURE_RATE),
  refund: new SimulatedRefundProvider(config.REFUND_FAILURE_RATE),
};
const jobs: Job[] = [expireOrdersJob(db, config, log), outboxRelayJob(db, config, providers, log)];

const stop = startJobs(jobs, log);
// Keeps the process alive even when no job timer is pending.
const keepAlive = setInterval(() => {}, 60_000);

async function shutdown(signal: string) {
  log.info({ signal }, 'shutting down');
  clearInterval(keepAlive);
  await stop();
  await db.destroy();
  process.exit(0);
}
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
