import { Router } from 'express';
import { idParam } from '@bm/shared/api/common';
import {
  createNoticeRequestSchema,
  listNoticesQuerySchema,
  updateNoticeRequestSchema,
} from '@bm/shared/api/notices';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRequireUser } from '../../middleware/auth';
import { createRequireMembership, requireRole } from '../../middleware/org';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { NoticesController } from './notices.controller';
import { NoticesService } from './notices.service';

export interface NoticesRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

export function createNoticesRoutes(deps: NoticesRouteDeps): Router {
  const router = Router();
  const service = new NoticesService(deps.prisma);
  const controller = new NoticesController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  router.get('/', validate({ query: listNoticesQuerySchema }), controller.listNotices);

  router.post(
    '/',
    requireRole('landlord', 'caretaker'),
    validate({ body: createNoticeRequestSchema }),
    controller.createNotice,
  );

  router.patch(
    '/:id',
    requireRole('landlord', 'caretaker'),
    validate({ params: idParam, body: updateNoticeRequestSchema }),
    controller.updateNotice,
  );

  // Role and building visibility are enforced in NoticesService so unassigned caretakers get 404.
  router.delete('/:id', validate({ params: idParam }), controller.deleteNotice);

  return router;
}
