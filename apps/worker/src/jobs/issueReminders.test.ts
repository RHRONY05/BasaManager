import { describe, it, expect, vi } from 'vitest';
import {
  diffCalendarDays,
  issueRemindersJob,
  reminderKindForOffset,
  runIssueReminders,
} from './issueReminders.js';
import type { JobContext } from './index.js';

describe('issueReminders', () => {
  it('has expected schedule and ttl', () => {
    expect(issueRemindersJob.name).toBe('issueReminders');
    expect(issueRemindersJob.schedule).toBe('0 9 * * *');
    expect(issueRemindersJob.ttlMs).toBe(120_000);
  });

  it('computes Dhaka calendar day offsets for all 4 reminder windows', () => {
    expect(diffCalendarDays('2026-12-07', '2026-12-10')).toBe(-3);
    expect(reminderKindForOffset(-3)).toBe('before');

    expect(diffCalendarDays('2026-12-10', '2026-12-10')).toBe(0);
    expect(reminderKindForOffset(0)).toBe('due');

    expect(diffCalendarDays('2026-12-11', '2026-12-10')).toBe(1);
    expect(reminderKindForOffset(1)).toBe('overdue1');

    expect(diffCalendarDays('2026-12-17', '2026-12-10')).toBe(7);
    expect(reminderKindForOffset(7)).toBe('overdue7');

    expect(reminderKindForOffset(-2)).toBeUndefined();
    expect(reminderKindForOffset(3)).toBeUndefined();
  });

  it('queues reminders for -3, 0, +1, +7 and deduplicates across Redis and DB', async () => {
    const bills = [
      {
        id: 'bill-before',
        orgId: 'org-1',
        leaseId: 'lease-1',
        dueDate: new Date('2026-12-13T00:00:00Z'), // -3 from 2026-12-10
        totalPoisha: BigInt(1000000),
        paidPoisha: BigInt(0),
        lease: { org: { status: 'active' } },
      },
      {
        id: 'bill-due',
        orgId: 'org-1',
        leaseId: 'lease-2',
        dueDate: new Date('2026-12-10T00:00:00Z'), // 0
        totalPoisha: BigInt(1000000),
        paidPoisha: BigInt(200000),
        lease: { org: { status: 'active' } },
      },
      {
        id: 'bill-overdue1',
        orgId: 'org-1',
        leaseId: 'lease-3',
        dueDate: new Date('2026-12-09T00:00:00Z'), // +1
        totalPoisha: BigInt(1000000),
        paidPoisha: BigInt(0),
        lease: { org: { status: 'active' } },
      },
      {
        id: 'bill-overdue7',
        orgId: 'org-1',
        leaseId: 'lease-4',
        dueDate: new Date('2026-12-03T00:00:00Z'), // +7
        totalPoisha: BigInt(1000000),
        paidPoisha: BigInt(0),
        lease: { org: { status: 'active' } },
      },
      {
        id: 'bill-other',
        orgId: 'org-1',
        leaseId: 'lease-5',
        dueDate: new Date('2026-12-08T00:00:00Z'), // +2 (no reminder)
        totalPoisha: BigInt(1000000),
        paidPoisha: BigInt(0),
        lease: { org: { status: 'active' } },
      },
    ];

    const redisKeys = new Set<string>();
    const outboxInserted: Array<Record<string, unknown>> = [];
    const seenDedupeKeys = new Set<string>();
    const jobRunsCreated: Array<Record<string, unknown>> = [];

    const mockTx = {
      bill: {
        findMany: vi.fn().mockResolvedValue(bills),
        fields: { paidPoisha: 'paidPoisha' },
      },
      $executeRaw: vi
        .fn()
        .mockImplementation((strings: TemplateStringsArray, orgId: string, payloadJson: string) => {
          const sql = strings.join('?');
          expect(sql).toContain(
            "ON CONFLICT ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING",
          );
          const payload = JSON.parse(payloadJson) as Record<string, unknown>;
          const key = String(payload.dedupeKey);
          if (seenDedupeKeys.has(key)) {
            return Promise.resolve(0);
          }
          seenDedupeKeys.add(key);
          outboxInserted.push({ orgId, type: 'bill.reminder', payload });
          return Promise.resolve(1);
        }),
      jobRun: {
        create: vi.fn().mockImplementation(({ data }) => {
          jobRunsCreated.push(data);
          return Promise.resolve({ id: 'jr-1' });
        }),
      },
    };

    const ctx = {
      prisma: {
        $tx: vi.fn().mockImplementation((_auth, cb) => cb(mockTx)),
      },
      redis: {
        set: vi.fn().mockImplementation(async (key: string) => {
          if (redisKeys.has(key)) return null;
          redisKeys.add(key);
          return 'OK';
        }),
        del: vi.fn().mockResolvedValue(1),
      } as never,
      logger: { info: vi.fn(), error: vi.fn() } as never,
      // 2026-12-10 03:00Z == 2026-12-10 09:00 Asia/Dhaka
      now: () => new Date('2026-12-10T03:00:00.000Z'),
    } as unknown as JobContext;

    const first = await runIssueReminders(ctx);
    expect(first).toEqual({ evaluated: 5, queued: 4, skipped: 0 });
    expect(outboxInserted.map((o) => (o.payload as Record<string, unknown>).kind)).toEqual([
      'before',
      'due',
      'overdue1',
      'overdue7',
    ]);
    expect(jobRunsCreated).toHaveLength(1);

    // Second run on the same day should deduplicate via Redis
    const second = await runIssueReminders(ctx);
    expect(second).toEqual({ evaluated: 5, queued: 0, skipped: 4 });
    expect(outboxInserted).toHaveLength(4);
  });

  it('skips DB insert if Redis was cleared but outbox dedupeKey already exists', async () => {
    const bills = [
      {
        id: 'bill-due',
        orgId: 'org-1',
        leaseId: 'lease-1',
        dueDate: new Date('2026-12-10T00:00:00Z'),
        totalPoisha: BigInt(500000),
        paidPoisha: BigInt(0),
        lease: { org: { status: 'active' } },
      },
    ];

    const executeRaw = vi.fn().mockResolvedValue(0);
    const mockTx = {
      bill: {
        findMany: vi.fn().mockResolvedValue(bills),
        fields: { paidPoisha: 'paidPoisha' },
      },
      $executeRaw: executeRaw,
      jobRun: { create: vi.fn().mockResolvedValue({ id: 'jr-2' }) },
    };

    const ctx = {
      prisma: { $tx: vi.fn().mockImplementation((_auth, cb) => cb(mockTx)) },
      redis: { set: vi.fn().mockResolvedValue('OK'), del: vi.fn() } as never,
      logger: { info: vi.fn(), error: vi.fn() } as never,
      now: () => new Date('2026-12-10T03:00:00.000Z'),
    } as unknown as JobContext;

    const res = await runIssueReminders(ctx);
    expect(res).toEqual({ evaluated: 1, queued: 0, skipped: 1 });
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});
