import { describe, it, expect, vi, beforeEach } from 'vitest';
import type http from 'node:http';

type Next = (e?: Error) => void;
const state = vi.hoisted(() => ({
  middleware: null as null | ((s: unknown, n: Next) => Promise<void>),
  onConn: null as null | ((s: unknown) => void),
  close: vi.fn((cb: () => void) => cb()),
  adapter: vi.fn(),
  verify: vi.fn(),
  setServer: vi.fn(),
  opts: null as null | {
    allowRequest?: (
      req: { headers: { origin?: string } },
      cb: (err: string | null | undefined, ok: boolean) => void,
    ) => void;
  },
}));

vi.mock('socket.io', () => ({
  Server: vi.fn().mockImplementation(function (_server: unknown, opts: typeof state.opts) {
    state.opts = opts;
    return {
      adapter: state.adapter,
      use: (fn: (s: unknown, n: Next) => Promise<void>) => {
        state.middleware = fn;
      },
      on: (_e: string, fn: (s: unknown) => void) => {
        state.onConn = fn;
      },
      close: state.close,
    };
  }),
}));
vi.mock('@socket.io/redis-adapter', () => ({ createAdapter: vi.fn().mockReturnValue('adapter') }));
vi.mock('../lib/tokens', () => ({ verifyAccessToken: state.verify }));
vi.mock('./emit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./emit')>()),
  setRealtimeServer: state.setServer,
}));

import { attachRealtime, isAllowedSocketOrigin } from './io';

const quit = vi.fn().mockResolvedValue('OK');
const mockSessionFindUnique = vi.fn().mockResolvedValue({ id: 's1', revokedAt: null });

function makeDeps(
  txImpl?: (ctx: { orgId: string | null }, fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>,
) {
  return {
    env: { APP_URL: 'http://x', JWT_SECRET: 's' },
    redis: { duplicate: vi.fn().mockReturnValue({ quit }) },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    prisma: {
      session: {
        findUnique: mockSessionFindUnique,
      },
      $tx:
        txImpl ??
        vi.fn(async (_ctx, fn) =>
          fn({
            membership: { findMany: vi.fn().mockResolvedValue([]) },
          }),
        ),
    },
  } as never;
}

function makeSock(cookie?: string) {
  const handlers = new Map<string, (...args: unknown[]) => Promise<void> | void>();
  return {
    handshake: { headers: { cookie } },
    data: {} as Record<string, unknown>,
    join: vi.fn(),
    leave: vi.fn(),
    on: vi.fn((event: string, fn: (...args: unknown[]) => Promise<void> | void) => {
      handlers.set(event, fn);
    }),
    trigger: async (event: string, ...args: unknown[]) => {
      const fn = handlers.get(event);
      if (fn) await fn(...args);
    },
  };
}

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const MEM_ID = '33333333-3333-4333-8333-333333333333';
const BLDG_ID = '44444444-4444-4444-8444-444444444444';
const REQ_ID = '55555555-5555-4555-8555-555555555555';
const LEASE_ID = '66666666-6666-4666-8666-666666666666';

describe('attachRealtime', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects when cookie is missing', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    const next = vi.fn();
    await state.middleware!(makeSock(), next);
    expect(next.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('rejects an invalid token', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    state.verify.mockResolvedValue(null);
    const next = vi.fn();
    await state.middleware!(makeSock('bm_at=abc'), next);
    expect(next.mock.calls[0]![0]).toBeInstanceOf(Error);
  });

  it('rejects a revoked session', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    state.verify.mockResolvedValue({ sub: USER_ID, sid: 's1' });
    mockSessionFindUnique.mockResolvedValueOnce({ id: 's1', revokedAt: new Date() });
    const next = vi.fn();
    await state.middleware!(makeSock('bm_at=abc'), next);
    expect(next.mock.calls[0]![0]).toBeInstanceOf(Error);
    expect(next.mock.calls[0]![0].message).toBe('Session revoked');
  });

  it('always checks session lookup in prisma and rejects missing session without optional skip', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    state.verify.mockResolvedValue({ sub: USER_ID, sid: 's-missing' });
    mockSessionFindUnique.mockResolvedValueOnce(null);
    const next = vi.fn();
    await state.middleware!(makeSock('bm_at=abc'), next);
    expect(mockSessionFindUnique).toHaveBeenCalledWith({ where: { id: 's-missing' } });
    expect(next.mock.calls[0]![0]).toBeInstanceOf(Error);
    expect(next.mock.calls[0]![0].message).toBe('Session revoked');
  });

  it('accepts a valid token, stores identity and joins the user room', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    state.verify.mockResolvedValue({ sub: USER_ID, sid: 's1' });
    const s = makeSock('a=1; bm_at=tok%20en');
    const next = vi.fn();
    await state.middleware!(s, next);
    expect(next).toHaveBeenCalledWith();
    expect(s.data).toEqual({ userId: USER_ID, sessionId: 's1' });
    state.onConn!(s);
    expect(s.join).toHaveBeenCalledWith(`user:${USER_ID}`);
    const anon = makeSock();
    state.onConn!(anon);
    expect(anon.join).not.toHaveBeenCalled();
  });

  it('wraps thrown Error and non-Error failures', async () => {
    await attachRealtime({} as http.Server, makeDeps());
    const next = vi.fn();
    state.verify.mockRejectedValueOnce(new Error('e'));
    await state.middleware!(makeSock('bm_at=t'), next);
    state.verify.mockRejectedValueOnce('str');
    await state.middleware!(makeSock('bm_at=t'), next);
    expect(next.mock.calls[0]![0].message).toBe('e');
    expect(next.mock.calls[1]![0].message).toBe('str');
  });

  it('close tears down server and redis clients', async () => {
    const { close } = await attachRealtime({} as http.Server, makeDeps());
    await close();
    expect(state.setServer).toHaveBeenLastCalledWith(null);
    expect(state.close).toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(2);
  });

  describe('room:join and room:leave', () => {
    it('rejects invalid payload or non-UUID id without joining or leaving', async () => {
      await attachRealtime({} as http.Server, makeDeps());
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);

      const joinAck = vi.fn();
      await s.trigger('room:join', { type: 'building', id: 'not-a-uuid' }, joinAck);
      expect(joinAck).toHaveBeenCalledWith({ ok: false, error: 'Invalid room payload' });
      expect(s.join).toHaveBeenCalledTimes(1);

      const leaveAck = vi.fn();
      await s.trigger('room:leave', { type: 'unknown', id: BLDG_ID }, leaveAck);
      expect(leaveAck).toHaveBeenCalledWith({ ok: false, error: 'Invalid room payload' });
      expect(s.leave).not.toHaveBeenCalled();
    });

    it('authorizes building room for landlord, assigned caretaker, and active-lease tenant', async () => {
      const txLandlord = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'landlord' }]),
            },
          });
        }
        return fn({
          building: { findFirst: vi.fn().mockResolvedValue({ id: BLDG_ID }) },
        });
      });
      await attachRealtime({} as http.Server, makeDeps(txLandlord));
      const s1 = makeSock();
      s1.data.userId = USER_ID;
      state.onConn!(s1);
      const ack1 = vi.fn();
      await s1.trigger('room:join', { type: 'building', id: BLDG_ID }, ack1);
      expect(s1.join).toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(ack1).toHaveBeenCalledWith({ ok: true });

      const caretakerAssignFind = vi
        .fn()
        .mockResolvedValueOnce({ buildingId: BLDG_ID })
        .mockResolvedValueOnce({ buildingId: BLDG_ID }) // the post-join re-check
        .mockResolvedValueOnce(null);
      const txCaretaker = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'caretaker' }]),
            },
          });
        }
        return fn({
          caretakerBuilding: {
            findFirst: caretakerAssignFind,
            findMany: vi.fn().mockResolvedValue([{ buildingId: BLDG_ID }]),
          },
        });
      });
      await attachRealtime({} as http.Server, makeDeps(txCaretaker));
      const s2 = makeSock();
      s2.data.userId = USER_ID;
      state.onConn!(s2);
      const ackAllowed = vi.fn();
      await s2.trigger('room:join', { type: 'building', id: BLDG_ID }, ackAllowed);
      expect(s2.join).toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(ackAllowed).toHaveBeenCalledWith({ ok: true });

      const ackDenied = vi.fn();
      await s2.trigger('room:join', { type: 'building', id: BLDG_ID }, ackDenied);
      expect(ackDenied).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });
      expect(s2.join).toHaveBeenCalledWith(`org:${ORG_ID}`);
      expect(s2.join).toHaveBeenCalledWith(`building:${BLDG_ID}:staff`);
      // user room + org room + staff room on connect, plus the one allowed room:join
      expect(s2.join).toHaveBeenCalledTimes(4);

      const leaseTenantFind = vi.fn().mockResolvedValue({ leaseId: LEASE_ID });
      const txTenant = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'tenant' }]),
            },
          });
        }
        return fn({ leaseTenant: { findFirst: leaseTenantFind } });
      });
      await attachRealtime({} as http.Server, makeDeps(txTenant));
      const s3 = makeSock();
      s3.data.userId = USER_ID;
      state.onConn!(s3);
      const ack3 = vi.fn();
      await s3.trigger('room:join', { type: 'building', id: BLDG_ID }, ack3);
      expect(s3.join).toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(s3.join).not.toHaveBeenCalledWith(`org:${ORG_ID}`);
      expect(ack3).toHaveBeenCalledWith({ ok: true });
    });

    it('#36: on connect joins staff rooms: org + org:landlord for landlords, org + building:<id>:staff per assigned building for caretakers', async () => {
      const orgTwo = '77777777-7777-4777-8777-777777777777';
      const orgTenant = '88888888-8888-4888-8888-888888888888';
      const bldgB = '99999999-9999-4999-8999-999999999999';
      const membershipFindMany = vi.fn().mockResolvedValue([
        { id: 'm-landlord', orgId: ORG_ID, role: 'landlord' },
        { id: 'm-care', orgId: orgTwo, role: 'caretaker' },
        { id: 'm-tenant', orgId: orgTenant, role: 'tenant' },
      ]);
      const caretakerBuildingFindMany = vi.fn().mockResolvedValue([{ buildingId: BLDG_ID }]);

      await attachRealtime(
        {} as http.Server,
        makeDeps(async (_ctx, fn) =>
          fn({
            membership: { findMany: membershipFindMany },
            caretakerBuilding: { findMany: caretakerBuildingFindMany },
          }),
        ),
      );
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);

      await vi.waitFor(() => {
        expect(s.join).toHaveBeenCalledWith(`org:${ORG_ID}`);
        expect(s.join).toHaveBeenCalledWith(`org:${ORG_ID}:landlord`);
        expect(s.join).toHaveBeenCalledWith(`org:${orgTwo}`);
        expect(s.join).toHaveBeenCalledWith(`building:${BLDG_ID}:staff`);
      });
      expect(s.join).not.toHaveBeenCalledWith(`org:${orgTwo}:landlord`);
      expect(s.join).not.toHaveBeenCalledWith(`building:${bldgB}:staff`);
      expect(s.join).not.toHaveBeenCalledWith(`org:${orgTenant}`);
      expect(s.join).not.toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(caretakerBuildingFindMany).toHaveBeenCalledWith({
        where: { orgId: orgTwo, membershipId: 'm-care' },
        select: { buildingId: true },
      });
      expect(membershipFindMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          status: 'active',
          role: { in: ['landlord', 'caretaker'] },
          org: { status: 'active' },
        },
        select: { id: true, orgId: true, role: true },
      });
    });

    it('a tenant socket joins no staff room on connect', async () => {
      await attachRealtime(
        {} as http.Server,
        makeDeps(async (_ctx, fn) =>
          fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'tenant' }]),
            },
          }),
        ),
      );
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);
      await new Promise((r) => setTimeout(r, 10));
      expect(s.join.mock.calls.map((c) => c[0])).toEqual([`user:${USER_ID}`]);
    });

    it('leaves staff rooms if membership or assignment disappears between initial query and post-join re-check', async () => {
      const membershipFindMany = vi
        .fn()
        .mockResolvedValueOnce([{ id: MEM_ID, orgId: ORG_ID, role: 'caretaker' }])
        .mockResolvedValueOnce([]);

      await attachRealtime(
        {} as http.Server,
        makeDeps(async (_ctx, fn) =>
          fn({
            membership: { findMany: membershipFindMany },
            caretakerBuilding: { findMany: vi.fn().mockResolvedValue([{ buildingId: BLDG_ID }]) },
          }),
        ),
      );
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);

      await vi.waitFor(() => {
        expect(s.join).toHaveBeenCalledWith(`org:${ORG_ID}`);
        expect(s.leave).toHaveBeenCalledWith(`org:${ORG_ID}`);
        expect(s.leave).toHaveBeenCalledWith(`building:${BLDG_ID}:staff`);
      });
      expect(membershipFindMany).toHaveBeenCalledTimes(2);
    });

    it('#42: the handshake refuses a foreign Origin and accepts the app origin or no Origin', async () => {
      await attachRealtime({} as http.Server, makeDeps());
      const allowRequest = state.opts!.allowRequest!;
      const decide = (origin?: string) =>
        new Promise<boolean>((resolve) =>
          allowRequest({ headers: origin === undefined ? {} : { origin } }, (_err, ok) => resolve(ok)),
        );
      expect(await decide('http://x')).toBe(true);
      expect(await decide(undefined)).toBe(true);
      expect(await decide('https://docs.basamanager.rhrony05.me')).toBe(false);
      expect(await decide('http://x:8080')).toBe(false);
      expect(await decide('null')).toBe(false);

      expect(
        isAllowedSocketOrigin('https://basamanager.rhrony05.me', 'https://basamanager.rhrony05.me/'),
      ).toBe(true);
      expect(
        isAllowedSocketOrigin('https://staging.basamanager.rhrony05.me', 'https://basamanager.rhrony05.me'),
      ).toBe(false);
    });

    it('#46: a missing or empty Origin is refused on staging and prod, allowed on dev and test', () => {
      const app = 'https://basamanager.rhrony05.me';
      for (const env of ['prod', 'staging'] as const) {
        expect(isAllowedSocketOrigin(undefined, app, env)).toBe(false);
        expect(isAllowedSocketOrigin('', app, env)).toBe(false);
        expect(isAllowedSocketOrigin(app, app, env)).toBe(true);
      }
      for (const env of ['test', 'dev'] as const) {
        expect(isAllowedSocketOrigin(undefined, 'http://x', env)).toBe(true);
        expect(isAllowedSocketOrigin('', 'http://x', env)).toBe(true);
        expect(isAllowedSocketOrigin('http://evil', 'http://x', env)).toBe(false);
      }
    });

    it('authorizes request room for landlord, assigned caretaker, and lease tenant, and denies others', async () => {
      const leaseTenantFindFirst = vi
        .fn()
        .mockResolvedValueOnce({ leaseId: LEASE_ID })
        .mockResolvedValueOnce({ leaseId: LEASE_ID }) // the post-join re-check
        .mockResolvedValueOnce(null);
      const caretakerBuildingFindFirst = vi
        .fn()
        .mockResolvedValueOnce({ buildingId: BLDG_ID })
        .mockResolvedValueOnce({ buildingId: BLDG_ID }) // the post-join re-check
        .mockResolvedValueOnce(null);

      // Tenant: allowed on own lease, denied on other lease
      const txTenant = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'tenant' }]),
            },
          });
        }
        return fn({
          maintenanceRequest: {
            findFirst: vi.fn().mockResolvedValue({ id: REQ_ID, buildingId: BLDG_ID, leaseId: LEASE_ID }),
          },
          leaseTenant: { findFirst: leaseTenantFindFirst },
        });
      });

      await attachRealtime({} as http.Server, makeDeps(txTenant));
      const sTenant = makeSock();
      sTenant.data.userId = USER_ID;
      state.onConn!(sTenant);

      const ackOk = vi.fn();
      await sTenant.trigger('room:join', { type: 'request', id: REQ_ID }, ackOk);
      expect(sTenant.join).toHaveBeenCalledWith(`request:${REQ_ID}`);
      expect(ackOk).toHaveBeenCalledWith({ ok: true });

      const ackNo = vi.fn();
      await sTenant.trigger('room:join', { type: 'request', id: REQ_ID }, ackNo);
      expect(ackNo).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });

      // Caretaker: allowed if assigned to request's building, denied otherwise
      const txCaretaker = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'caretaker' }]),
            },
          });
        }
        return fn({
          maintenanceRequest: {
            findFirst: vi.fn().mockResolvedValue({ id: REQ_ID, buildingId: BLDG_ID, leaseId: LEASE_ID }),
          },
          caretakerBuilding: { findFirst: caretakerBuildingFindFirst },
        });
      });

      await attachRealtime({} as http.Server, makeDeps(txCaretaker));
      const sCaretaker = makeSock();
      sCaretaker.data.userId = USER_ID;
      state.onConn!(sCaretaker);

      const ackCaretakerOk = vi.fn();
      await sCaretaker.trigger('room:join', { type: 'request', id: REQ_ID }, ackCaretakerOk);
      expect(ackCaretakerOk).toHaveBeenCalledWith({ ok: true });

      const ackCaretakerNo = vi.fn();
      await sCaretaker.trigger('room:join', { type: 'request', id: REQ_ID }, ackCaretakerNo);
      expect(ackCaretakerNo).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });

      // Landlord: allowed for request in org
      const txLandlord = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi.fn().mockResolvedValue([{ id: MEM_ID, orgId: ORG_ID, role: 'landlord' }]),
            },
          });
        }
        return fn({
          maintenanceRequest: {
            findFirst: vi.fn().mockResolvedValue({ id: REQ_ID, buildingId: BLDG_ID, leaseId: LEASE_ID }),
          },
        });
      });

      await attachRealtime({} as http.Server, makeDeps(txLandlord));
      const sLandlord = makeSock();
      sLandlord.data.userId = USER_ID;
      state.onConn!(sLandlord);

      const ackLandlordOk = vi.fn();
      await sLandlord.trigger('room:join', { type: 'request', id: REQ_ID }, ackLandlordOk);
      expect(ackLandlordOk).toHaveBeenCalledWith({ ok: true });
    });

    it('review S3: room:join only considers memberships of ACTIVE organisations', async () => {
      const findMany = vi.fn().mockResolvedValue([]);
      await attachRealtime(
        {} as http.Server,
        makeDeps(async (_ctx, fn) => fn({ membership: { findMany } })),
      );
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);
      const ack = vi.fn();
      await s.trigger('room:join', { type: 'building', id: BLDG_ID }, ack);
      expect(ack).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });
      expect(s.join).not.toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: USER_ID, status: 'active', org: { status: 'active' } },
        }),
      );
    });

    it('review round 2: room:join leaves the room again when the org was suspended during the join', async () => {
      let suspended = false;
      const tx = vi.fn(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            membership: {
              findMany: vi
                .fn()
                .mockImplementation(async () =>
                  suspended ? [] : [{ id: MEM_ID, orgId: ORG_ID, role: 'landlord' }],
                ),
            },
          });
        }
        return fn({ building: { findFirst: vi.fn().mockResolvedValue({ id: BLDG_ID }) } });
      });
      await attachRealtime({} as http.Server, makeDeps(tx));
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);
      s.join.mockImplementation(async (room: string) => {
        if (room === `building:${BLDG_ID}`) suspended = true; // the suspension commits during the join
      });
      const ack = vi.fn();
      await s.trigger('room:join', { type: 'building', id: BLDG_ID }, ack);
      expect(s.leave).toHaveBeenCalledWith(`building:${BLDG_ID}`);
      expect(ack).toHaveBeenCalledWith({ ok: false, error: 'Forbidden' });
    });

    it('leaves room on room:leave', async () => {
      await attachRealtime({} as http.Server, makeDeps());
      const s = makeSock();
      s.data.userId = USER_ID;
      state.onConn!(s);

      const leaveAck = vi.fn();
      await s.trigger('room:leave', { type: 'request', id: REQ_ID }, leaveAck);
      expect(s.leave).toHaveBeenCalledWith(`request:${REQ_ID}`);
      expect(leaveAck).toHaveBeenCalledWith({ ok: true });
    });
  });
});
