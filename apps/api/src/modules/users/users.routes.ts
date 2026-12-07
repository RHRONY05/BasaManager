import { Router } from 'express';
import {
  updateMeRequestSchema,
  changePasswordRequestSchema,
  deleteAccountRequestSchema,
} from '@bm/shared/api/auth';
import type { Logger } from 'pino';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { createRequireUser } from '../../middleware/auth';
import { createLockAlertLimiter } from '../../lib/mailLimiter';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';

export interface UsersRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
  logger?: Logger;
}

export function createUsersRoutes(deps: UsersRouteDeps): Router {
  const router = Router();
  const service = new UsersService(deps.prisma, deps.logger, createLockAlertLimiter(deps.redis));
  const controller = new UsersController(service, deps.env);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);

  router.get('/', controller.getMe);
  router.patch('/', validate({ body: updateMeRequestSchema }), controller.updateMe);
  router.post(
    '/change-password',
    rateLimiters.authSensitiveLimiter,
    validate({ body: changePasswordRequestSchema }),
    controller.changePassword,
  );
  router.delete(
    '/',
    rateLimiters.authSensitiveLimiter,
    validate({ body: deleteAccountRequestSchema }),
    controller.deleteAccount,
  );
  router.get('/sessions', controller.listSessions);
  router.delete('/sessions/:id', controller.revokeSession);

  return router;
}
