import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { ErrorCode } from '@bm/shared/errors';
import type { Db, TenantCtx } from '../../config/db';
import { storage } from '../../config/storage/index';
import { clock } from '../../lib/clock';
import { DocumentsService } from './documents.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const MEMBERSHIP_ID = '44444444-4444-4444-8444-444444444444';
const LEASE_ID = '55555555-5555-4555-8555-555555555555';
const FILE_ID = '66666666-6666-4666-8666-666666666666';
const DOC_ID = '77777777-7777-4777-8777-777777777777';

function ctxFor(role: TenantCtx['role'], userId = USER_ID): TenantCtx {
  return { orgId: ORG_ID, userId, role, isAdmin: false };
}

describe('DocumentsService', () => {
  const mockTx = {
    lease: { findFirst: vi.fn() },
    document: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    file: { update: vi.fn(), deleteMany: vi.fn() },
    $queryRaw: vi.fn(),
  };

  // Partial mock supplies only the $tx method required by DocumentsService.
  const mockPrisma = {
    $tx: vi.fn().mockImplementation((_ctx, fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
  } as unknown as Db;

  const mockLogger = {
    warn: vi.fn(),
  } as unknown as Logger;

  const service = new DocumentsService(mockPrisma, mockLogger);

  beforeEach(() => {
    vi.clearAllMocks();
    clock.set('2026-04-01T10:00:00.000Z');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clock.reset();
  });

  it('hides documents completely from caretakers on list, attach, and delete (404)', async () => {
    await expect(
      service.listLeaseDocuments(ctxFor('caretaker'), MEMBERSHIP_ID, LEASE_ID),
    ).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.NOT_FOUND,
    });
    await expect(
      service.attachDocument(ctxFor('caretaker'), MEMBERSHIP_ID, LEASE_ID, {
        kind: 'agreement',
        fileId: FILE_ID,
      }),
    ).rejects.toMatchObject({ status: 404, code: ErrorCode.NOT_FOUND });
    await expect(service.deleteDocument(ctxFor('caretaker'), MEMBERSHIP_ID, DOC_ID)).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.NOT_FOUND,
    });
    expect(mockPrisma.$tx).not.toHaveBeenCalled();
  });

  it('lists lease documents for landlord or lease tenant as DocumentDto array', async () => {
    const now = clock.now();
    mockTx.lease.findFirst.mockResolvedValue({ id: LEASE_ID });
    mockTx.document.findMany.mockResolvedValue([
      {
        id: DOC_ID,
        leaseId: LEASE_ID,
        kind: 'agreement',
        fileId: FILE_ID,
        createdAt: now,
        file: { mime: 'application/pdf', sizeBytes: 1234 },
        uploader: { id: USER_ID, fullName: 'Abdur Rahman' },
      },
    ]);

    const docs = await service.listLeaseDocuments(ctxFor('tenant'), MEMBERSHIP_ID, LEASE_ID);
    expect(docs).toEqual([
      {
        id: DOC_ID,
        leaseId: LEASE_ID,
        kind: 'agreement',
        fileId: FILE_ID,
        mime: 'application/pdf',
        sizeBytes: 1234,
        uploadedBy: { id: USER_ID, fullName: 'Abdur Rahman' },
        createdAt: now.toISOString(),
      },
    ]);
  });

  it('enforces file kind, uploader ownership, and conflict on attachDocument', async () => {
    mockTx.lease.findFirst.mockResolvedValue({ id: LEASE_ID });

    mockTx.$queryRaw.mockResolvedValueOnce([{ id: FILE_ID, kind: 'payment_proof', uploaded_by: USER_ID }]);
    await expect(
      service.attachDocument(ctxFor('landlord'), MEMBERSHIP_ID, LEASE_ID, {
        kind: 'agreement',
        fileId: FILE_ID,
      }),
    ).rejects.toMatchObject({ status: 400, code: ErrorCode.VALIDATION_FAILED });

    mockTx.$queryRaw.mockResolvedValueOnce([{ id: FILE_ID, kind: 'document', uploaded_by: OTHER_USER_ID }]);
    await expect(
      service.attachDocument(ctxFor('landlord'), MEMBERSHIP_ID, LEASE_ID, {
        kind: 'agreement',
        fileId: FILE_ID,
      }),
    ).rejects.toMatchObject({ status: 404, code: ErrorCode.NOT_FOUND });

    mockTx.$queryRaw.mockResolvedValueOnce([{ id: FILE_ID, kind: 'document', uploaded_by: USER_ID }]);
    mockTx.document.findFirst.mockResolvedValueOnce({ id: DOC_ID });
    await expect(
      service.attachDocument(ctxFor('landlord'), MEMBERSHIP_ID, LEASE_ID, {
        kind: 'agreement',
        fileId: FILE_ID,
      }),
    ).rejects.toMatchObject({ status: 409, code: ErrorCode.CONFLICT });

    mockTx.$queryRaw.mockResolvedValueOnce([{ id: FILE_ID, kind: 'document', uploaded_by: USER_ID }]);
    mockTx.document.findFirst.mockResolvedValueOnce(null);
    mockTx.document.create.mockResolvedValueOnce({
      id: DOC_ID,
      leaseId: LEASE_ID,
      kind: 'nid_front',
      fileId: FILE_ID,
      createdAt: clock.now(),
      file: { mime: 'image/png', sizeBytes: 420 },
      uploader: { id: USER_ID, fullName: 'Abdur Rahman' },
    });

    const created = await service.attachDocument(ctxFor('landlord'), MEMBERSHIP_ID, LEASE_ID, {
      kind: 'nid_front',
      fileId: FILE_ID,
    });
    expect(created.kind).toBe('nid_front');
    expect(created.sizeBytes).toBe(420);
  });

  it('returns 403 when lease tenant tries to delete own document and 404 for another tenant', async () => {
    mockTx.document.findFirst.mockResolvedValueOnce({
      id: DOC_ID,
      fileId: FILE_ID,
      file: { publicId: 'basamanager/test/org/1/document/f1', resourceType: 'raw' },
      lease: { tenants: [{ membershipId: MEMBERSHIP_ID }] },
    });
    await expect(service.deleteDocument(ctxFor('tenant'), MEMBERSHIP_ID, DOC_ID)).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.FORBIDDEN,
    });

    mockTx.document.findFirst.mockResolvedValueOnce({
      id: DOC_ID,
      fileId: FILE_ID,
      file: { publicId: 'basamanager/test/org/1/document/f1', resourceType: 'raw' },
      lease: { tenants: [] },
    });
    await expect(service.deleteDocument(ctxFor('tenant'), MEMBERSHIP_ID, DOC_ID)).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('deletes document, storage object, and file row on success; keeps file tombstone if storage delete fails', async () => {
    const publicId = `basamanager/test/org/${ORG_ID}/document/${FILE_ID}`;
    mockTx.document.findFirst.mockResolvedValue({
      id: DOC_ID,
      fileId: FILE_ID,
      file: { publicId, resourceType: 'raw' },
      lease: { tenants: [] },
    });
    mockTx.$queryRaw.mockResolvedValue([{ id: DOC_ID }]);
    const deleteSpy = vi.spyOn(storage, 'delete').mockResolvedValueOnce(undefined);

    await expect(service.deleteDocument(ctxFor('landlord'), MEMBERSHIP_ID, DOC_ID)).resolves.toEqual({
      deleted: true,
    });
    expect(mockTx.document.delete).toHaveBeenCalledWith({ where: { id: DOC_ID } });
    expect(mockTx.file.update).toHaveBeenCalledWith({
      where: { id: FILE_ID },
      data: { deletedAt: clock.now() },
    });
    expect(deleteSpy).toHaveBeenCalledWith(publicId, 'raw');
    expect(mockTx.file.deleteMany).toHaveBeenCalledWith({ where: { id: FILE_ID, orgId: ORG_ID } });

    vi.clearAllMocks();
    mockTx.document.findFirst.mockResolvedValue({
      id: DOC_ID,
      fileId: FILE_ID,
      file: { publicId, resourceType: 'raw' },
      lease: { tenants: [] },
    });
    mockTx.$queryRaw.mockResolvedValue([{ id: DOC_ID }]);
    vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('network timeout'));

    await expect(service.deleteDocument(ctxFor('landlord'), MEMBERSHIP_ID, DOC_ID)).resolves.toEqual({
      deleted: true,
    });
    expect(mockTx.file.update).toHaveBeenCalled();
    expect(mockTx.file.deleteMany).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalled();
  });
});
