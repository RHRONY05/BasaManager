import { Router } from 'express';
import { idParam } from '@bm/shared/api/common';
import {
  deletePushSubscriptionRequestSchema,
  listNotificationsQuerySchema,
  pushSubscriptionRequestSchema,
  updateNotificationPreferencesRequestSchema,
} from '@bm/shared/api/notifications';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRequireUser } from '../../middleware/auth';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

export interface NotificationsRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
}

export function createNotificationsRoutes(deps: NotificationsRouteDeps): {
  notificationsRouter: Router;
  preferencesRouter: Router;
  pushRouter: Router;
} {
  const service = new NotificationsService(deps.prisma, deps.env.APP_ENV);
  const controller = new NotificationsController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);

  const notificationsRouter = Router();
  notificationsRouter.use(rateLimiters.generalLimiter);
  notificationsRouter.use(requireUser);
  notificationsRouter.get(
    '/',
    validate({ query: listNotificationsQuerySchema }),
    controller.listNotifications,
  );
  notificationsRouter.get('/unread-count', controller.getUnreadCount);
  notificationsRouter.post('/read-all', controller.markAllRead);
  notificationsRouter.post('/:id/read', validate({ params: idParam }), controller.markRead);

  const preferencesRouter = Router();
  preferencesRouter.use(rateLimiters.generalLimiter);
  preferencesRouter.use(requireUser);
  preferencesRouter.get('/', controller.getPreferences);
  preferencesRouter.put(
    '/',
    validate({ body: updateNotificationPreferencesRequestSchema }),
    controller.updatePreferences,
  );

  const pushRouter = Router();
  pushRouter.use(rateLimiters.generalLimiter);
  pushRouter.use(requireUser);
  pushRouter.post(
    '/subscriptions',
    validate({ body: pushSubscriptionRequestSchema }),
    controller.upsertPushSubscription,
  );
  pushRouter.delete(
    '/subscriptions',
    validate({ body: deletePushSubscriptionRequestSchema }),
    controller.deletePushSubscription,
  );

  return {
    notificationsRouter,
    preferencesRouter,
    pushRouter,
  };
}
