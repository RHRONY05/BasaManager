import { Router } from 'express';
import { idParam } from '@bm/shared/api/common';
import {
  assignMaintenanceSchema,
  createMaintenanceRequestSchema,
  listMaintenanceQuerySchema,
  maintenanceCommentSchema,
  maintenanceStatusChangeSchema,
} from '@bm/shared/api/maintenance';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { createRequireUser } from '../../middleware/auth';
import { createRequireMembership, requireRole } from '../../middleware/org';
import { MaintenanceService } from './maintenance.service';
import { MaintenanceController } from './maintenance.controller';

export interface MaintenanceRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

export function createMaintenanceRoutes(deps: MaintenanceRouteDeps): Router {
  const router = Router();
  const service = new MaintenanceService(deps.prisma);
  const controller = new MaintenanceController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  router.post(
    '/',
    requireRole('tenant'),
    validate({ body: createMaintenanceRequestSchema }),
    controller.createRequest,
  );

  router.get('/', validate({ query: listMaintenanceQuerySchema }), controller.listRequests);

  router.get('/:id', validate({ params: idParam }), controller.getRequest);

  router.post(
    '/:id/assign',
    requireRole('landlord', 'caretaker'),
    validate({ params: idParam, body: assignMaintenanceSchema }),
    controller.assignRequest,
  );

  router.post(
    '/:id/status',
    validate({ params: idParam, body: maintenanceStatusChangeSchema }),
    controller.changeStatus,
  );

  router.post(
    '/:id/comments',
    validate({ params: idParam, body: maintenanceCommentSchema }),
    controller.addComment,
  );

  return router;
}
