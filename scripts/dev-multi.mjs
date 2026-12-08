// Runs two API instances (:3000 and :3001) and two workers against the same database, plus the
// web app (proxied to :3000). Used to watch several instances share the work: each order is
// expired, emailed and refunded by exactly one worker, whichever claims it first.
// A script rather than an npm one-liner so the per-process environment works on every OS.
import concurrently from 'concurrently';

const api = (port) => ({
  name: `api:${port}`,
  command: 'npm run start -w @fena/api',
  env: { API_PORT: String(port) },
});
const worker = (n) => ({ name: `worker${n}`, command: 'npm run start:worker -w @fena/api' });

const { result } = concurrently(
  [
    api(3000),
    api(3001),
    worker(1),
    worker(2),
    { name: 'web', command: 'npm run dev -w @fena/web' },
  ],
  { prefixColors: ['blue', 'cyan', 'magenta', 'yellow', 'green'], killOthersOn: ['failure'] },
);

result.catch(() => process.exit(1));
