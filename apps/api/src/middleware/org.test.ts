import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { ErrorCode } from '@bm/shared/errors';
import { createRequireMembership, requireRole } from './org';
import type { Db } from '../config/db';
import { ApiError } from '../lib/ApiError';

describe('org middleware', () => {
  it('rejects missing or invalid X-Org-Id header', async () => {
    const mockDb = {} as unknown as Db;
    const requireMembership = createRequireMembership(mockDb);

    const reqMissing = { headers: {} } as unknown as Request;
    const res = {} as Response;
    const nextMissing = vi.fn();
    await requireMembership(reqMissing, res, nextMissing);
    expect(nextMissing).toHaveBeenCalledWith(expect.any(ApiError));

    const reqInvalid = { headers: { 'x-org-id': 'not-a-uuid' } } as unknown as Request;
    const nextInvalid = vi.fn();
    await requireMembership(reqInvalid, res, nextInvalid);
    expect(nextInvalid).toHaveBeenCalledWith(expect.any(ApiError));
  });

  it('rejects unauthenticated user or nonexistent membership', async () => {
    const validOrgId = 'a0000000-0000-0000-0000-000000000001';
    const mockDb = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => {
        return fn({
          membership: {
            findFirst: vi.fn().mockResolvedValue(null),
          },
        });
      }),
    } as unknown as Db;

    const requireMembership = createRequireMembership(mockDb);

    const req = {
      headers: { 'x-org-id': validOrgId },
      user: { id: 'u1' },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn();

    await requireMembership(req, res, next);
    expect(next).toHaveBeenCalledWith(expect.any(ApiError));
  });

  it('enforces requireRole', () => {
    const checkLandlord = requireRole('landlord');

    const reqForbidden = { org: { role: 'tenant' } } as unknown as Request;
    const res = {} as Response;
    const nextForbidden = vi.fn();
    checkLandlord(reqForbidden, res, nextForbidden);
    expect(nextForbidden).toHaveBeenCalledWith(expect.any(ApiError));

    const reqOk = { org: { role: 'landlord' } } as unknown as Request;
    const nextOk = vi.fn();
    checkLandlord(reqOk, res, nextOk);
    expect(nextOk).toHaveBeenCalledWith();
  });

  it('sets tenantCtx.isAdmin to false on org routes even for platform admins (Issue #14)', async () => {
    const validOrgId = 'a0000000-0000-0000-0000-000000000001';
    const mockDb = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => {
        return fn({
          membership: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'm1',
              role: 'landlord',
              status: 'active',
              org: { status: 'active' },
            }),
          },
        });
      }),
    } as unknown as Db;

    const requireMembership = createRequireMembership(mockDb);

    const req = {
      headers: { 'x-org-id': validOrgId },
      user: { id: 'u1', isPlatformAdmin: true },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn();

    await requireMembership(req, res, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.tenantCtx).toEqual({
      orgId: validOrgId,
      userId: 'u1',
      role: 'landlord',
      isAdmin: false,
    });
  });

  it('rejects suspended organization with 423 ORG_SUSPENDED for active members', async () => {
    const validOrgId = 'a0000000-0000-0000-0000-000000000001';
    const mockDb = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => {
        return fn({
          membership: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'm1',
              role: 'tenant',
              status: 'active',
              org: { status: 'suspended' },
            }),
          },
        });
      }),
    } as unknown as Db;

    const requireMembership = createRequireMembership(mockDb);

    const req = {
      headers: { 'x-org-id': validOrgId },
      user: { id: 'u1' },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn();

    await requireMembership(req, res, next);
    expect(next).toHaveBeenCalledWith(expect.any(ApiError));
    const err = next.mock.calls[0]?.[0] as ApiError;
    expect(err.code).toBe(ErrorCode.ORG_SUSPENDED);
    expect(err.status).toBe(423);
  });

  it('returns 404 NOT_FOUND for removed memberships even if org is suspended', async () => {
    const validOrgId = 'a0000000-0000-0000-0000-000000000001';
    const mockDb = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => {
        return fn({
          membership: {
            findFirst: vi.fn().mockResolvedValue({
              id: 'm1',
              role: 'tenant',
              status: 'removed',
              org: { status: 'suspended' },
            }),
          },
        });
      }),
    } as unknown as Db;

    const requireMembership = createRequireMembership(mockDb);

    const req = {
      headers: { 'x-org-id': validOrgId },
      user: { id: 'u1' },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn();

    await requireMembership(req, res, next);
    const err = next.mock.calls[0]?.[0] as ApiError;
    expect(err.code).toBe(ErrorCode.NOT_FOUND);
    expect(err.status).toBe(404);
  });
});
