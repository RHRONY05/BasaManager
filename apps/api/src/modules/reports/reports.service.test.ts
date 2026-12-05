import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import type { Db, TenantCtx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { ReportsService } from './reports.service';

const CTX: TenantCtx = {
  orgId: 'a0000000-0000-4000-8000-000000000001',
  userId: 'b0000000-0000-4000-8000-000000000001',
  role: 'landlord',
  isAdmin: false,
};

const BUILDING_ID = 'c0000000-0000-4000-8000-000000000001';
const LEASE_ID = 'd0000000-0000-4000-8000-000000000001';

describe('ReportsService', () => {
  it('queues a building monthly statement file and pdf.render outbox message in one tx', async () => {
    const fileCreate = vi.fn().mockResolvedValue({});
    const outboxCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockTx = {
      building: { findFirst: vi.fn().mockResolvedValue({ id: BUILDING_ID }) },
      file: { create: fileCreate },
      outboxMessage: { createMany: outboxCreateMany },
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;

    const service = new ReportsService(db, { APP_ENV: 'test', STORAGE_DRIVER: 'local' });
    const res = await service.queueStatement(CTX, { buildingId: BUILDING_ID, month: '2026-02' });

    expect(res.fileId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: res.fileId,
        orgId: CTX.orgId,
        provider: 'local',
        resourceType: 'raw',
        format: 'pdf',
        mime: 'application/pdf',
        sizeBytes: 0,
        sha256: '',
        kind: 'statement_pdf',
        uploadedBy: CTX.userId,
      }),
    });
    expect(outboxCreateMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: CTX.orgId,
          type: 'pdf.render',
          payload: {
            fileId: res.fileId,
            kind: 'statement_pdf',
            buildingId: BUILDING_ID,
            month: '2026-02',
          },
          nextAttemptAt: expect.any(Date),
        },
      ],
    });
  });

  it('queues a lease date-range statement', async () => {
    const outboxCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockTx = {
      lease: { findFirst: vi.fn().mockResolvedValue({ id: LEASE_ID }) },
      file: { create: vi.fn().mockResolvedValue({}) },
      outboxMessage: { createMany: outboxCreateMany },
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;

    const service = new ReportsService(db, { APP_ENV: 'prod', STORAGE_DRIVER: 'cloudinary' });
    const res = await service.queueStatement(CTX, {
      leaseId: LEASE_ID,
      from: '2026-01-01',
      to: '2026-02-28',
    });

    expect(outboxCreateMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: CTX.orgId,
          type: 'pdf.render',
          payload: {
            fileId: res.fileId,
            kind: 'statement_pdf',
            leaseId: LEASE_ID,
            from: '2026-01-01',
            to: '2026-02-28',
          },
          nextAttemptAt: expect.any(Date),
        },
      ],
    });
  });

  it('throws 404 NOT_FOUND without writing when building or lease does not belong to the org', async () => {
    const fileCreate = vi.fn();
    const outboxCreateMany = vi.fn();
    const mockTx = {
      building: { findFirst: vi.fn().mockResolvedValue(null) },
      lease: { findFirst: vi.fn().mockResolvedValue(null) },
      file: { create: fileCreate },
      outboxMessage: { createMany: outboxCreateMany },
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;
    const service = new ReportsService(db, { APP_ENV: 'test', STORAGE_DRIVER: 'local' });

    await expect(
      service.queueStatement(CTX, { buildingId: BUILDING_ID, month: '2026-02' }),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      status: 404,
    });
    await expect(
      service.queueStatement(CTX, { leaseId: LEASE_ID, from: '2026-01-01', to: '2026-02-01' }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(fileCreate).not.toHaveBeenCalled();
    expect(outboxCreateMany).not.toHaveBeenCalled();
  });
});
