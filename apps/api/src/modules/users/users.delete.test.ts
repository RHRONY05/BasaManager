import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import type { Db } from '../../config/db';
import { storage } from '../../config/storage';
import { ApiError } from '../../lib/ApiError';
import { hashPassword } from '../../lib/passwords';
import * as emit from '../../realtime/emit';
import { UsersService } from './users.service';

vi.mock('../../config/storage', () => ({ storage: { delete: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../../realtime/emit', () => ({ emitSessionRevoked: vi.fn().mockResolvedValue(undefined) }));

/** UsersService.deleteAccount with a mocked Tx (review 1, decisions 1, 5, 6, 9). */
const USER = '44444444-4444-4444-8444-444444444444';
const ORG = '55555555-5555-4555-8555-555555555555';
const PASSWORD = 'correct horse battery staple';
let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

const logger = { warn: vi.fn() } as unknown as import('pino').Logger;

interface Opts {
  user?: { deletedAt: Date | null; passwordHash: string | null } | null;
  lockedDeletedAt?: Date | null | 'missing';
  memberships?: Array<{ id: string; orgId: string; role: string; status: string }>;
  leases?: string[];
  /** Other live tenants per lease id. */
  others?: Record<string, number>;
  docs?: Array<{ id: string; fileId: string; publicId: string; resourceType: string }>;
}

function world(o: Opts = {}) {
  const tx = {
    $queryRaw: vi
      .fn()
      .mockResolvedValue(o.lockedDeletedAt === 'missing' ? [] : [{ deleted_at: o.lockedDeletedAt ?? null }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    membership: {
      findMany: vi
        .fn()
        .mockResolvedValue(o.memberships ?? [{ id: 'mem-1', orgId: ORG, role: 'tenant', status: 'active' }]),
      update: vi.fn().mockResolvedValue({}),
    },
    leaseTenant: {
      findMany: vi.fn().mockResolvedValue((o.leases ?? []).map((leaseId) => ({ leaseId }))),
      count: vi.fn(async (args: { where: { leaseId: string } }) => o.others?.[args.where.leaseId] ?? 0),
    },
    document: {
      findMany: vi.fn().mockResolvedValue(
        (o.docs ?? []).map((d) => ({
          id: d.id,
          fileId: d.fileId,
          file: { publicId: d.publicId, resourceType: d.resourceType },
        })),
      ),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    file: { updateMany: vi.fn().mockResolvedValue({}), deleteMany: vi.fn().mockResolvedValue({}) },
    caretakerBuilding: { deleteMany: vi.fn().mockResolvedValue({}) },
    session: { deleteMany: vi.fn().mockResolvedValue({}) },
    oauthAccount: { deleteMany: vi.fn().mockResolvedValue({}) },
    pushSubscription: { deleteMany: vi.fn().mockResolvedValue({}) },
    notificationPreference: { deleteMany: vi.fn().mockResolvedValue({}) },
    authToken: { deleteMany: vi.fn().mockResolvedValue({}) },
    user: { update: vi.fn().mockResolvedValue({}) },
  };
  const db = {
    user: {
      findUnique: vi
        .fn()
        .mockResolvedValue(o.user === undefined ? { id: USER, deletedAt: null, passwordHash } : o.user),
    },
    $tx: vi.fn(async (_ctx: unknown, fn: (t: typeof tx) => unknown) => fn(tx)),
    // V16: a wrong password goes through the login lockout counter (verifyUserPasswordWithLockout)
    $queryRaw: vi.fn().mockResolvedValue([{ failed_login_count: 1, locked_until: null }]),
  };
  return { tx, db, svc: new UsersService(db as unknown as Db, logger) };
}

async function apiError(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error('expected an ApiError');
}

beforeEach(() => {
  vi.mocked(logger.warn).mockClear();
  vi.mocked(storage.delete).mockReset().mockResolvedValue(undefined);
  vi.mocked(emit.emitSessionRevoked).mockReset().mockResolvedValue(undefined);
});

describe('UsersService.deleteAccount', () => {
  it('401 when the user is missing or already deleted, before the password is checked', async () => {
    for (const user of [null, { deletedAt: new Date(), passwordHash }]) {
      const { svc, db } = world({ user });
      expect(
        (await apiError(svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' }))).code,
      ).toBe(ErrorCode.UNAUTHENTICATED);
      expect(db.$tx).not.toHaveBeenCalled();
    }
  });

  it('401 INVALID_CREDENTIALS for a wrong password or an OAuth-only account, before ownership (409)', async () => {
    const owner = [{ id: 'mem-1', orgId: ORG, role: 'landlord', status: 'active' }];
    for (const o of [
      { memberships: owner },
      { memberships: owner, user: { deletedAt: null, passwordHash: null } },
    ]) {
      const { svc, db } = world(o);
      expect(
        (await apiError(svc.deleteAccount(USER, { password: 'wrong password!', confirmation: 'DELETE' })))
          .code,
      ).toBe(ErrorCode.INVALID_CREDENTIALS);
      expect(db.$tx).not.toHaveBeenCalled();
    }
  });

  it('409 LANDLORD_MUST_TRANSFER for an active landlord with the right password; nothing is written', async () => {
    const { svc, tx } = world({
      memberships: [{ id: 'mem-1', orgId: ORG, role: 'landlord', status: 'active' }],
    });
    expect(
      (await apiError(svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' }))).code,
    ).toBe(ErrorCode.LANDLORD_MUST_TRANSFER);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('401 when a concurrent deletion won the row lock', async () => {
    for (const lockedDeletedAt of [new Date(), 'missing'] as const) {
      const { svc, tx } = world({ lockedDeletedAt });
      expect(
        (await apiError(svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' }))).code,
      ).toBe(ErrorCode.UNAUTHENTICATED);
      expect(tx.user.update).not.toHaveBeenCalled();
    }
  });

  it('sole tenant = no other tenant whose account still exists: NIDs of that lease only', async () => {
    const { svc, tx } = world({ leases: ['lease-sole', 'lease-shared'], others: { 'lease-shared': 1 } });
    await svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' });
    const countWhere = tx.leaseTenant.count.mock.calls[0]![0].where;
    expect(countWhere).toEqual(
      expect.objectContaining({ membershipId: { not: 'mem-1' }, membership: { user: { deletedAt: null } } }),
    );
    const docWhere = tx.document.findMany.mock.calls[0]![0].where;
    expect(docWhere.OR[1]).toEqual({
      leaseId: { in: ['lease-sole'] },
      kind: { in: ['nid_front', 'nid_back'] },
    });
    expect(tx.user.update.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({ email: `deleted+${USER}@invalid`, phone: null, passwordHash: null }),
    );
  });

  it('doomed files: stored objects deleted after the commit; a failed delete is logged and kept for retention', async () => {
    const { svc, tx, db } = world({
      docs: [
        { id: 'd1', fileId: 'f1', publicId: 'p1', resourceType: 'image' },
        { id: 'd2', fileId: 'f2', publicId: 'p2', resourceType: 'raw' },
      ],
    });
    vi.mocked(storage.delete).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('cdn down'));
    expect(await svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' })).toEqual({
      deleted: true,
    });
    expect(tx.document.deleteMany).toHaveBeenCalled();
    expect(tx.file.updateMany).toHaveBeenCalled();
    expect(storage.delete).toHaveBeenNthCalledWith(1, 'p1', 'image');
    expect(storage.delete).toHaveBeenNthCalledWith(2, 'p2', 'raw');
    // one $tx for the deletion, one for the files row of the object that was deleted
    expect(db.$tx).toHaveBeenCalledTimes(2);
    expect(tx.file.deleteMany).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('a socket failure after the commit is logged and the deletion still succeeds', async () => {
    const { svc } = world();
    vi.mocked(emit.emitSessionRevoked).mockRejectedValueOnce(new Error('redis down'));
    expect(await svc.deleteAccount(USER, { password: PASSWORD, confirmation: 'DELETE' })).toEqual({
      deleted: true,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER }),
      expect.stringContaining('revoking live sockets failed'),
    );
  });
});
