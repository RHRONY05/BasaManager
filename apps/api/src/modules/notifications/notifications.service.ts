import { ErrorCode } from '@bm/shared/errors';
import {
  isLockedNotificationType,
  resolvePreferences,
  type ResolvedNotificationPreference,
} from '@bm/shared/notifications';
import { PAGE_LIMIT_DEFAULT, type AppEnv } from '@bm/shared/api/common';
import type {
  ListNotificationsQuery,
  NotificationDto,
  PushSubscriptionDto,
  PushSubscriptionRequest,
  UpdateNotificationPreferencesRequest,
} from '@bm/shared/api/notifications';
import type { Db, Prisma } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';

interface NotificationRow {
  id: string;
  orgId: string | null;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
}

function toNotificationDto(row: NotificationRow): NotificationDto {
  return {
    id: row.id,
    orgId: row.orgId,
    type: row.type,
    title: row.title,
    body: row.body,
    link: row.link,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * User-scoped notifications, preferences, and Web Push subscription management.
 */
export class NotificationsService {
  constructor(
    private readonly prisma: Db,
    private readonly appEnv: AppEnv = 'dev',
  ) {}

  /**
   * Lists the current user's notifications with deterministic cursor pagination (`createdAt desc, id desc`).
   */
  async listNotifications(
    userId: string,
    query: Partial<ListNotificationsQuery> = {},
  ): Promise<{ items: NotificationDto[]; nextCursor: string | null }> {
    const limit = query.limit ?? PAGE_LIMIT_DEFAULT;

    return this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      const where: Prisma.NotificationWhereInput = { userId };

      if (query.cursor) {
        const cursorRow = await tx.notification.findFirst({
          where: { id: query.cursor, userId },
          select: { id: true, createdAt: true },
        });
        if (!cursorRow) {
          return { items: [], nextCursor: null };
        }
        where.OR = [
          { createdAt: { lt: cursorRow.createdAt } },
          { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
        ];
      }

      const rows = await tx.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore && items.length > 0 ? items[items.length - 1]!.id : null;

      return {
        items: items.map(toNotificationDto),
        nextCursor,
      };
    });
  }

  /**
   * Counts unread notifications for the signed-in user.
   */
  async getUnreadCount(userId: string): Promise<{ count: number }> {
    return this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      const count = await tx.notification.count({
        where: { userId, readAt: null },
      });
      return { count };
    });
  }

  /**
   * Marks a single notification as read (idempotent; throws NOT_FOUND if not owned by user).
   */
  async markRead(userId: string, id: string): Promise<NotificationDto> {
    return this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      const existing = await tx.notification.findFirst({
        where: { id, userId },
      });

      if (!existing) {
        throw ApiError.notFound('Notification not found');
      }

      if (existing.readAt !== null) {
        return toNotificationDto(existing);
      }

      const updated = await tx.notification.update({
        where: { id },
        data: { readAt: clock.now() },
      });

      return toNotificationDto(updated);
    });
  }

  /**
   * Marks all unread notifications for the signed-in user as read.
   */
  async markAllRead(userId: string): Promise<{ updated: number }> {
    return this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      const result = await tx.notification.updateMany({
        where: { userId, readAt: null },
        data: { readAt: clock.now() },
      });
      return { updated: result.count };
    });
  }

  /**
   * Returns all notification preferences merged with shared defaults.
   */
  async getPreferences(userId: string): Promise<ResolvedNotificationPreference[]> {
    const overrides = await this.prisma.notificationPreference.findMany({
      where: { userId },
    });
    return resolvePreferences(overrides);
  }

  /**
   * Upserts notification preferences, rejecting attempts to disable locked security/system types.
   */
  async updatePreferences(
    userId: string,
    input: UpdateNotificationPreferencesRequest,
  ): Promise<ResolvedNotificationPreference[]> {
    const lockedViolations = input.preferences
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => isLockedNotificationType(item.type) && item.enabled === false);

    if (lockedViolations.length > 0) {
      throw new ApiError(
        ErrorCode.VALIDATION_FAILED,
        'Locked notification types cannot be disabled',
        lockedViolations.map(({ item, index }) => ({
          path: `preferences.${index}.enabled`,
          message: `Notification type '${item.type}' cannot be disabled`,
        })),
      );
    }

    // Deduplicate by (type, channel), keeping the last entry so redundant upserts are avoided.
    const deduped = new Map<string, UpdateNotificationPreferencesRequest['preferences'][number]>();
    for (const item of input.preferences) {
      deduped.set(`${item.type}:${item.channel}`, item);
    }

    const overrides = await this.prisma.$transaction(async (tx) => {
      for (const item of deduped.values()) {
        await tx.notificationPreference.upsert({
          where: {
            userId_type_channel: {
              userId,
              type: item.type,
              channel: item.channel,
            },
          },
          create: {
            userId,
            type: item.type,
            channel: item.channel,
            enabled: item.enabled,
          },
          update: {
            enabled: item.enabled,
          },
        });
      }

      return tx.notificationPreference.findMany({
        where: { userId },
      });
    });

    return resolvePreferences(overrides);
  }

  /**
   * Registers or refreshes a Web Push subscription keyed by endpoint.
   */
  async upsertPushSubscription(
    userId: string,
    input: PushSubscriptionRequest,
    userAgent: string | null,
  ): Promise<PushSubscriptionDto> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.endpoint);
    } catch {
      throw ApiError.validation([{ path: 'endpoint', message: 'Invalid push endpoint URL' }]);
    }

    const requireHttps = this.appEnv === 'staging' || this.appEnv === 'prod';
    const isAllowed = requireHttps
      ? parsedUrl.protocol === 'https:'
      : parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';

    if (!isAllowed) {
      throw ApiError.validation([
        {
          path: 'endpoint',
          message: requireHttps
            ? 'Push endpoint URL must use https'
            : 'Push endpoint URL must use http or https',
        },
      ]);
    }

    const subscription = await this.prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: {
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent,
      },
      update: {
        userId,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        userAgent,
      },
      select: {
        id: true,
        endpoint: true,
        createdAt: true,
      },
    });

    return {
      id: subscription.id,
      endpoint: subscription.endpoint,
      createdAt: subscription.createdAt.toISOString(),
    };
  }

  /**
   * Deletes a push subscription only if it belongs to the requesting user.
   */
  async deletePushSubscription(userId: string, endpoint: string): Promise<{ deleted: boolean }> {
    const result = await this.prisma.pushSubscription.deleteMany({
      where: {
        endpoint,
        userId,
      },
    });
    return { deleted: result.count > 0 };
  }
}
