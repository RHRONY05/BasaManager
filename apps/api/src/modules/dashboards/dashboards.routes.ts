import { Router } from 'express';
import { landlordDashboardQuerySchema } from '@bm/shared/api/dashboards';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRequireUser } from '../../middleware/auth';
import { createRequireMembership, requireRole } from '../../middleware/org';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { DashboardsController } from './dashboards.controller';
import { DashboardsService } from './dashboards.service';

export interface DashboardsRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

export function createDashboardsRoutes(deps: DashboardsRouteDeps): Router {
  const router = Router();
  const service = new DashboardsService(deps.prisma);
  const controller = new DashboardsController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  router.get(
    '/landlord',
    requireRole('landlord'),
    validate({ query: landlordDashboardQuerySchema }),
    controller.getLandlordDashboard,
  );

  router.get('/caretaker', requireRole('caretaker'), controller.getCaretakerDashboard);

  router.get('/tenant', requireRole('tenant'), controller.getTenantDashboard);

  return router;
}
