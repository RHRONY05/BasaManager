import type { Request, Response, NextFunction } from 'express';
import type { IdParam } from '@bm/shared/api/common';
import type {
  DeletePushSubscriptionRequest,
  ListNotificationsQuery,
  PushSubscriptionRequest,
  UpdateNotificationPreferencesRequest,
} from '@bm/shared/api/notifications';
import { getValidated } from '../../middleware/validate';
import type { NotificationsService } from './notifications.service';

export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  listNotifications = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query =
        getValidated<ListNotificationsQuery>(res, 'query') ??
        (req.query as unknown as ListNotificationsQuery) ??
        {};
      const result = await this.notificationsService.listNotifications(req.user!.id, query);
      res.status(200).json({
        data: result.items,
        page: { nextCursor: result.nextCursor },
      });
    } catch (err) {
      next(err);
    }
  };

  getUnreadCount = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.notificationsService.getUnreadCount(req.user!.id);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  markRead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const params = getValidated<IdParam>(res, 'params');
      const id = params?.id ?? (req.params.id as string);
      const result = await this.notificationsService.markRead(req.user!.id, id);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  markAllRead = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.notificationsService.markAllRead(req.user!.id);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  getPreferences = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await this.notificationsService.getPreferences(req.user!.id);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  updatePreferences = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body =
        getValidated<UpdateNotificationPreferencesRequest>(res, 'body') ??
        (req.body as UpdateNotificationPreferencesRequest);
      const result = await this.notificationsService.updatePreferences(req.user!.id, body);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  upsertPushSubscription = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body =
        getValidated<PushSubscriptionRequest>(res, 'body') ?? (req.body as PushSubscriptionRequest);
      const rawUa = req.headers['user-agent'];
      const userAgent = typeof rawUa === 'string' && rawUa.length > 0 ? rawUa : null;
      const result = await this.notificationsService.upsertPushSubscription(req.user!.id, body, userAgent);
      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  deletePushSubscription = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body =
        getValidated<DeletePushSubscriptionRequest>(res, 'body') ??
        (req.body as DeletePushSubscriptionRequest);
      const result = await this.notificationsService.deletePushSubscription(req.user!.id, body.endpoint);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };
}
