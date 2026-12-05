import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { Db } from '@bm/api/config/db';
import type { JobContext } from './index.js';
import { getPreviousMonthString, monthlyStatementsJob, runMonthlyStatements } from './monthlyStatements.js';

describe('monthlyStatements job', () => {
  it('computes previous month cleanly including January -> previous December', () => {
    expect(getPreviousMonthString('2026-03')).toBe('2026-02');
    expect(getPreviousMonthString('2027-01')).toBe('2026-12');
    expect(monthlyStatementsJob.name).toBe('monthlyStatements');
    expect(monthlyStatementsJob.schedule).toBe('0 6 1 * *');
    expect(monthlyStatementsJob.ttlMs).toBe(120_000);
  });

  it('queues statement.monthly, file placeholder, and pdf.render once per active building', async () => {
    const fileCreate = vi.fn().mockResolvedValue({});
    const outboxCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const jobRunCreate = vi.fn().mockResolvedValue({});
    const executeRaw = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    const db = {
      $tx: vi.fn().mockImplementation(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            building: {
              findMany: vi.fn().mockResolvedValue([
                { id: 'b1', orgId: 'o1', name: 'Villa 1' },
                { id: 'b2', orgId: 'o2', name: 'Tower 2' },
              ]),
            },
            jobRun: { create: jobRunCreate },
          });
        }
        return fn({
          organization: { findFirst: vi.fn().mockResolvedValue({ status: 'active' }) },
          $executeRaw: executeRaw,
          file: { create: fileCreate },
          outboxMessage: { createMany: outboxCreateMany },
        });
      }),
    } as unknown as Db;

    const jobCtx: JobContext = {
      prisma: db,
      redis: {} as never,
      logger: pino({ level: 'silent' }),
      env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
      now: () => new Date('2026-02-28T20:30:00.000Z'), // 2026-03-01 02:30 Dhaka -> 2026-02
    };

    const res = await runMonthlyStatements(jobCtx);
    expect(res.statementsQueued).toBe(1);
    expect(fileCreate).toHaveBeenCalledTimes(1);
    // review B1: the mail row carries the id of the file being rendered and links straight to it
    const fileId = fileCreate.mock.calls[0]![0].data.id as string;
    const mailJson = executeRaw.mock.calls[0]!.find(
      (a: unknown) => typeof a === 'string' && a.includes('"dedupeKey"'),
    ) as string;
    expect(JSON.parse(mailJson)).toMatchObject({
      fileId,
      link: `/l/reports?statement=${fileId}&org=o1`,
      month: '2026-02',
    });
    expect(outboxCreateMany.mock.calls[0]![0].data[0].payload.fileId).toBe(fileId);
    expect(outboxCreateMany).toHaveBeenCalledTimes(1);
    expect(jobRunCreate).toHaveBeenCalledWith({
      data: {
        job: 'monthlyStatements',
        status: 'ok',
        details: {
          month: '2026-02',
          buildingsEvaluated: 2,
          statementsQueued: 1,
        },
      },
    });
  });
});
