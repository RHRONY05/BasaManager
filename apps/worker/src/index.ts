import { loadEnv } from '@bm/api/config/env';
import { createRedis } from '@bm/api/config/redis';
import { createPrisma } from '@bm/api/config/db';
import { createLogger } from '@bm/api/lib/logger';
import { initSentry } from '@bm/api/config/sentry';
import { startWorker } from './boot';
import { jobs } from './jobs';

async function bootstrap() {
  let env;
  try {
    env = loadEnv();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    process.exit(1);
  }

  initSentry({ dsn: env.SENTRY_DSN_WORKER, release: env.SENTRY_RELEASE, environment: env.APP_ENV });
  const logger = createLogger({ level: env.LOG_LEVEL });

  const redis = createRedis(env.REDIS_URL);
  const prisma = createPrisma(env.DATABASE_WORKER_URL || env.DATABASE_URL);

  const worker = await startWorker({
    env: {
      APP_ENV: env.APP_ENV,
      STORAGE_DRIVER: env.STORAGE_DRIVER,
      SMTP_URL: env.SMTP_URL,
      MAIL_FROM: env.MAIL_FROM,
      APP_URL: env.APP_URL,
      VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: env.VAPID_SUBJECT,
    },
    logger,
    redis,
    prisma,
    jobs,
    exit: (code) => process.exit(code),
  });
  if (!worker) return;

  // Graceful shutdown
  let isShuttingDown = false;
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info({ signal }, `Worker received ${signal}, shutting down gracefully...`);
    try {
      await worker.shutdown();
      await prisma.$disconnect();
      logger.info('Worker shutdown complete.');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during worker shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Fatal worker bootstrap error: ${msg}\n`);
  process.exit(1);
});
