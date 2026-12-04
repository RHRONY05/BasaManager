import { describe, it, expect } from 'vitest';
import { NOTIFICATION_TYPES } from '@bm/shared';
import { renderOutboxEmail } from './render.js';

const APP_URL = 'https://basamanager.test/';

describe('renderOutboxEmail', () => {
  it('renders every NOTIFICATION_TYPES entry with BasaManager branding and plain-text fallback', async () => {
    for (const type of NOTIFICATION_TYPES) {
      const res = await renderOutboxEmail(
        type,
        {
          email: 'tenant@example.com',
          token: 'tok-123',
          role: 'tenant',
          orgName: 'Rahman Properties',
          billId: 'bill-1',
          periodMonth: '2026-11',
          dueDate: '2026-11-10',
          totalPoisha: 1500000,
          balancePoisha: 1500000,
          feePoisha: 25000,
          amountPoisha: 1500000,
          method: 'bkash',
          receiptNumber: 'BM-2026-000001',
          kind: 'before',
          reason: 'Invalid TrxID',
          unitLabel: '1A',
          buildingName: 'Rahman Villa',
        },
        APP_URL,
      );

      expect(res, `Expected rendered email for ${type}`).not.toBeNull();
      expect(res!.to).toBe('tenant@example.com');
      expect(res!.subject).toContain('BasaManager');
      expect(res!.html).toContain('#0b5a61');
      expect(res!.html).toContain('#f5f3ee');
      expect(res!.html).toContain('#17201e');
      expect(res!.html).not.toContain('undefined');
      expect(res!.text.length).toBeGreaterThan(20);
      expect(res!.text).not.toContain('undefined');
    }
  });

  it('returns null when recipient email is missing or type is unknown', async () => {
    expect(await renderOutboxEmail('user.verify_email', { token: 'abc' }, APP_URL)).toBeNull();
    expect(await renderOutboxEmail('pdf.render', { email: 'a@b.com', receiptId: 'r-1' }, APP_URL)).toBeNull();
  });

  it('builds expected auth and invite links without double slashes', async () => {
    const verify = await renderOutboxEmail('user.verify_email', { email: 'a@b.com', token: 'vtok' }, APP_URL);
    expect(verify!.html).toContain('https://basamanager.test/verify-email?token=vtok');
    expect(verify!.text).toContain('https://basamanager.test/verify-email?token=vtok');

    const reset = await renderOutboxEmail(
      'user.password_reset',
      { email: 'a@b.com', token: 'rtok' },
      APP_URL,
    );
    expect(reset!.html).toContain('https://basamanager.test/reset-password?token=rtok');

    const invite = await renderOutboxEmail(
      'invite.sent',
      { email: 'a@b.com', token: 'itok', role: 'caretaker', orgName: 'Sunrise Homes' },
      APP_URL,
    );
    expect(invite!.html).toContain('https://basamanager.test/invite/itok');
    expect(invite!.html).toContain('Sunrise Homes');
  });

  it('renders all 4 bill reminder kinds distinctly', async () => {
    const kinds = ['before', 'due', 'overdue1', 'overdue7'] as const;
    const subjects = new Set<string>();

    for (const kind of kinds) {
      const res = await renderOutboxEmail(
        'bill.reminder',
        { to: 't@example.com', billId: 'b1', kind, periodMonth: '2026-12', balancePoisha: 500000 },
        APP_URL,
      );
      expect(res).not.toBeNull();
      subjects.add(res!.subject);
    }

    expect(subjects.size).toBe(4);
  });

  it('formats BDT poisha accurately in billing and payment emails', async () => {
    const res = await renderOutboxEmail(
      'bill.late_fee',
      { email: 't@example.com', billId: 'b1', feePoisha: 25000, totalPoisha: 525000 },
      APP_URL,
    );
    expect(res!.html).toContain('৳250.00');
    expect(res!.html).toContain('৳5,250.00');
  });
});
