import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  LOCKED_NOTIFICATION_TYPES,
  NOTIFICATION_TYPES,
  isLockedNotificationType,
  resolvePreferences,
} from './notifications';
import {
  updateNotificationPreferencesRequestSchema,
  pushSubscriptionRequestSchema,
} from './api/notifications';

describe('shared notifications', () => {
  it('defines defaults for every notification type', () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(DEFAULT_NOTIFICATION_PREFERENCES[type]).toBeDefined();
    }
  });

  it('marks security/platform notification types as locked', () => {
    for (const type of LOCKED_NOTIFICATION_TYPES) {
      expect(isLockedNotificationType(type)).toBe(true);
      expect(DEFAULT_NOTIFICATION_PREFERENCES[type].locked).toBe(true);
    }
    expect(isLockedNotificationType('bill.issued')).toBe(false);
    expect(isLockedNotificationType('unknown.type')).toBe(false);
  });

  it('merges user overrides onto defaults while keeping locked types intact', () => {
    const resolved = resolvePreferences([
      { type: 'bill.issued', channel: 'email', enabled: false },
      { type: 'maintenance.created', channel: 'email', enabled: true },
      { type: 'user.password_reset', channel: 'email', enabled: false },
    ]);

    const billIssued = resolved.find((r) => r.type === 'bill.issued');
    expect(billIssued).toEqual({
      type: 'bill.issued',
      inApp: true,
      email: false,
      push: true,
      locked: false,
    });

    const maintenance = resolved.find((r) => r.type === 'maintenance.created');
    expect(maintenance).toEqual({
      type: 'maintenance.created',
      inApp: true,
      email: true,
      push: true,
      locked: false,
    });

    const reset = resolved.find((r) => r.type === 'user.password_reset');
    expect(reset?.email).toBe(true);
    expect(reset?.locked).toBe(true);
  });

  it('validates preference update and push subscription schemas', () => {
    expect(
      updateNotificationPreferencesRequestSchema.safeParse({
        preferences: [{ type: 'bill.issued', channel: 'push', enabled: false }],
      }).success,
    ).toBe(true);

    expect(
      updateNotificationPreferencesRequestSchema.safeParse({
        preferences: [],
      }).success,
    ).toBe(false);

    expect(
      pushSubscriptionRequestSchema.safeParse({
        endpoint: 'https://push.example.com/sub/123',
        keys: { p256dh: 'key-p256dh', auth: 'key-auth' },
      }).success,
    ).toBe(true);

    expect(
      pushSubscriptionRequestSchema.safeParse({
        endpoint: 'not-a-url',
        keys: { p256dh: '', auth: 'a' },
      }).success,
    ).toBe(false);
  });
});
