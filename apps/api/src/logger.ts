import { pino, type LoggerOptions } from 'pino';
import type { Config } from './config';

/**
 * Query strings can carry personal data (`/orders?email=…`, `/customers/me?email=…`), so
 * request logs record only the path.
 */
export function pathOnly(url: string | undefined): string | undefined {
  return url?.split('?')[0];
}

export function loggerOptions(config: Config, name: string): LoggerOptions {
  return {
    name,
    level: config.LOG_LEVEL,
    serializers: {
      req: (req: { method?: string; url?: string; id?: string }) => ({
        id: req.id,
        method: req.method,
        url: pathOnly(req.url),
      }),
    },
    ...(config.LOG_PRETTY
      ? { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss.l' } } }
      : {}),
  };
}

export function createLogger(config: Config, name: string) {
  return pino(loggerOptions(config, name));
}
