import { z } from 'zod';
import { notificationChannelSchema } from '../enums';
import { notificationTypeSchema } from '../notifications';
import { cursorQuerySchema, dataEnvelope, listEnvelope, uuidSchema } from './common';

export const notificationDtoSchema = z
  .object({
    id: uuidSchema,
    orgId: uuidSchema.nullable(),
    type: z.string(),
    title: z.string(),
    body: z.string().nullable(),
    link: z.string().nullable(),
    readAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'NotificationDto' });
export type NotificationDto = z.infer<typeof notificationDtoSchema>;

export const listNotificationsQuerySchema = cursorQuerySchema.extend({
  cursor: uuidSchema.optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

export const notificationsListResponseSchema = listEnvelope(notificationDtoSchema).meta({
  id: 'NotificationsListResponse',
});
export type NotificationsListResponse = z.infer<typeof notificationsListResponseSchema>;

export const unreadCountDataSchema = z
  .object({
    count: z.number().int().nonnegative(),
  })
  .meta({ id: 'UnreadCountData' });

export const unreadCountResponseSchema = dataEnvelope(unreadCountDataSchema).meta({
  id: 'UnreadCountResponse',
});
export type UnreadCountResponse = z.infer<typeof unreadCountResponseSchema>;

export const markReadResponseSchema = dataEnvelope(notificationDtoSchema).meta({
  id: 'MarkReadResponse',
});
export type MarkReadResponse = z.infer<typeof markReadResponseSchema>;

export const markAllReadDataSchema = z
  .object({
    updated: z.number().int().nonnegative(),
  })
  .meta({ id: 'MarkAllReadData' });

export const markAllReadResponseSchema = dataEnvelope(markAllReadDataSchema).meta({
  id: 'MarkAllReadResponse',
});
export type MarkAllReadResponse = z.infer<typeof markAllReadResponseSchema>;

export const notificationPreferenceItemSchema = z
  .object({
    type: notificationTypeSchema,
    inApp: z.boolean(),
    email: z.boolean(),
    push: z.boolean(),
    locked: z.boolean(),
  })
  .meta({ id: 'NotificationPreferenceItem' });
export type NotificationPreferenceItem = z.infer<typeof notificationPreferenceItemSchema>;

export const notificationPreferencesResponseSchema = dataEnvelope(
  z.array(notificationPreferenceItemSchema),
).meta({
  id: 'NotificationPreferencesResponse',
});
export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;

export const notificationPreferenceUpdateItemSchema = z.object({
  type: notificationTypeSchema,
  channel: notificationChannelSchema,
  enabled: z.boolean(),
});
export type NotificationPreferenceUpdateItem = z.infer<typeof notificationPreferenceUpdateItemSchema>;

export const updateNotificationPreferencesRequestSchema = z
  .object({
    preferences: z.array(notificationPreferenceUpdateItemSchema).min(1).max(100),
  })
  .meta({ id: 'UpdateNotificationPreferencesRequest' });
export type UpdateNotificationPreferencesRequest = z.infer<typeof updateNotificationPreferencesRequestSchema>;

export const pushSubscriptionRequestSchema = z
  .object({
    endpoint: z.string().url().max(2048),
    keys: z.object({
      p256dh: z.string().min(1).max(512),
      auth: z.string().min(1).max(256),
    }),
  })
  .meta({ id: 'PushSubscriptionRequest' });
export type PushSubscriptionRequest = z.infer<typeof pushSubscriptionRequestSchema>;

export const pushSubscriptionDtoSchema = z
  .object({
    id: uuidSchema,
    endpoint: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: 'PushSubscriptionDto' });
export type PushSubscriptionDto = z.infer<typeof pushSubscriptionDtoSchema>;

export const pushSubscriptionResponseSchema = dataEnvelope(pushSubscriptionDtoSchema).meta({
  id: 'PushSubscriptionResponse',
});
export type PushSubscriptionResponse = z.infer<typeof pushSubscriptionResponseSchema>;

export const deletePushSubscriptionRequestSchema = z
  .object({
    endpoint: z.string().url().max(2048),
  })
  .meta({ id: 'DeletePushSubscriptionRequest' });
export type DeletePushSubscriptionRequest = z.infer<typeof deletePushSubscriptionRequestSchema>;

export const deletePushSubscriptionDataSchema = z
  .object({
    deleted: z.boolean(),
  })
  .meta({ id: 'DeletePushSubscriptionData' });

export const deletePushSubscriptionResponseSchema = dataEnvelope(deletePushSubscriptionDataSchema).meta({
  id: 'DeletePushSubscriptionResponse',
});
export type DeletePushSubscriptionResponse = z.infer<typeof deletePushSubscriptionResponseSchema>;
