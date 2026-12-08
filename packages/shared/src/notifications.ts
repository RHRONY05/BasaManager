import { z } from 'zod';
import { type NotificationChannel } from './enums';

export const NOTIFICATION_TYPES = [
  'user.verify_email',
  'user.password_reset',
  'user.security_alert',
  'invite.sent',
  'bill.issued',
  'bill.reminder',
  'bill.late_fee',
  'payment.claim_submitted',
  'payment.confirmed',
  'payment.rejected',
  'payment.voided',
  'payment.flagged',
  'maintenance.created',
  'maintenance.updated',
  'notice.posted',
  'lease.ended',
  'org.suspended',
  'statement.monthly',
] as const;

export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const LOCKED_NOTIFICATION_TYPES = [
  'user.verify_email',
  'user.password_reset',
  'user.security_alert',
  'invite.sent',
  'org.suspended',
  'payment.flagged',
] as const;

export type LockedNotificationType = (typeof LOCKED_NOTIFICATION_TYPES)[number];

export interface DefaultNotificationPreference {
  in_app: boolean;
  email: boolean;
  push: boolean;
  locked: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: Record<NotificationType, DefaultNotificationPreference> = {
  'user.verify_email': { in_app: false, email: true, push: false, locked: true },
  'user.password_reset': { in_app: false, email: true, push: false, locked: true },
  'user.security_alert': { in_app: true, email: true, push: false, locked: true },
  'invite.sent': { in_app: false, email: true, push: false, locked: true },
  'org.suspended': { in_app: true, email: true, push: false, locked: true },
  'bill.issued': { in_app: true, email: true, push: true, locked: false },
  'bill.reminder': { in_app: true, email: true, push: true, locked: false },
  'bill.late_fee': { in_app: true, email: true, push: true, locked: false },
  'payment.claim_submitted': { in_app: true, email: true, push: true, locked: false },
  'payment.confirmed': { in_app: true, email: true, push: true, locked: false },
  'payment.rejected': { in_app: true, email: true, push: true, locked: false },
  'payment.voided': { in_app: true, email: true, push: true, locked: false },
  // Money the app could not record (an online payment after move-out, #53): the landlord must refund it.
  'payment.flagged': { in_app: true, email: true, push: false, locked: true },
  'maintenance.created': { in_app: true, email: false, push: true, locked: false },
  'maintenance.updated': { in_app: true, email: false, push: true, locked: false },
  'notice.posted': { in_app: true, email: true, push: true, locked: false },
  'lease.ended': { in_app: true, email: true, push: false, locked: false },
  'statement.monthly': { in_app: true, email: true, push: false, locked: false },
};

const lockedSet = new Set<string>(LOCKED_NOTIFICATION_TYPES);

export function isLockedNotificationType(type: string): boolean {
  return lockedSet.has(type);
}

export interface NotificationPreferenceOverride {
  type: string;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface ResolvedNotificationPreference {
  type: NotificationType;
  inApp: boolean;
  email: boolean;
  push: boolean;
  locked: boolean;
}

export function resolvePreferences(
  overrides: readonly NotificationPreferenceOverride[],
): ResolvedNotificationPreference[] {
  const overrideMap = new Map<string, boolean>();
  for (const row of overrides) {
    overrideMap.set(`${row.type}:${row.channel}`, row.enabled);
  }

  return NOTIFICATION_TYPES.map((type) => {
    const def = DEFAULT_NOTIFICATION_PREFERENCES[type];
    if (def.locked) {
      return {
        type,
        inApp: def.in_app,
        email: def.email,
        push: def.push,
        locked: true,
      };
    }
    return {
      type,
      inApp: overrideMap.get(`${type}:in_app`) ?? def.in_app,
      email: overrideMap.get(`${type}:email`) ?? def.email,
      push: overrideMap.get(`${type}:push`) ?? def.push,
      locked: false,
    };
  });
}
