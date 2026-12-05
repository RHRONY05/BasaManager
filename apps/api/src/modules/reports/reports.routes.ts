import { Router } from 'express';
import { createStatementRequestSchema } from '@bm/shared/api/reports';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRequireUser } from '../../middleware/auth';
import { createRequireMembership, requireRole } from '../../middleware/org';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

export interface ReportsRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

export function createReportsRoutes(deps: ReportsRouteDeps): Router {
  const router = Router();
  const service = new ReportsService(deps.prisma, {
    APP_ENV: deps.env.APP_ENV,
    STORAGE_DRIVER: deps.env.STORAGE_DRIVER,
  });
  const controller = new ReportsController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  router.post(
    '/statements',
    requireRole('landlord'),
    validate({ body: createStatementRequestSchema }),
    controller.createStatement,
  );

  return router;
}
