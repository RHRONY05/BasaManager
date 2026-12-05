import { Router, type RequestHandler } from 'express';
import { idParam } from '@bm/shared/api/common';
import {
  adminOrgsQuerySchema,
  reactivateOrgRequestSchema,
  suspendOrgRequestSchema,
} from '@bm/shared/api/admin';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { ApiError } from '../../lib/ApiError';
import { createRequireUser } from '../../middleware/auth';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

export interface AdminRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

const requirePlatformAdmin: RequestHandler = (req, _res, next) => {
  if (!req.user) {
    return next(ApiError.unauthenticated('Authentication required'));
  }
  if (!req.user.isPlatformAdmin) {
    return next(ApiError.forbidden('Platform admin access required'));
  }
  return next();
};

export function createAdminRoutes(deps: AdminRouteDeps): Router {
  const router = Router();
  const service = new AdminService(deps.prisma);
  const controller = new AdminController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requirePlatformAdmin);

  router.get('/orgs', validate({ query: adminOrgsQuerySchema }), controller.listOrgs);

  router.post(
    '/orgs/:id/suspend',
    validate({ params: idParam, body: suspendOrgRequestSchema }),
    controller.suspendOrg,
  );

  router.post(
    '/orgs/:id/reactivate',
    validate({ params: idParam, body: reactivateOrgRequestSchema }),
    controller.reactivateOrg,
  );

  router.get('/health', controller.getHealth);

  return router;
}
