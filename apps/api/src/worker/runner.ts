import type { Logger } from 'pino';

export interface Job {
  name: string;
  intervalMs: number;
  /** One pass. Must be safe to run concurrently on several worker instances. */
  run(): Promise<void>;
}

/**
 * Runs each job in its own loop: run, wait `intervalMs`, repeat. A failing pass is logged
 * and retried on the next tick; it never stops the loop. `stop()` lets in-flight passes finish.
 */
export function startJobs(jobs: Job[], log: Logger) {
  let stopping = false;
  const timers = new Set<NodeJS.Timeout>();
  const inFlight = new Set<Promise<void>>();

  const schedule = (job: Job) => {
    if (stopping) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      const pass = job
        .run()
        .catch((err: unknown) => log.error({ err, job: job.name }, 'job pass failed'))
        .finally(() => {
          inFlight.delete(pass);
          schedule(job);
        });
      inFlight.add(pass);
    }, job.intervalMs);
    timers.add(timer);
  };

  jobs.forEach(schedule);
  log.info({ jobs: jobs.map((j) => j.name) }, 'worker started');

  return async function stop() {
    stopping = true;
    timers.forEach(clearTimeout);
    await Promise.allSettled([...inFlight]);
  };
}
