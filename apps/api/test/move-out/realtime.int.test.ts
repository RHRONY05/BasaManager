import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { createLogger } from '../../src/lib/logger';
import { attachRealtime } from '../../src/realtime/io';
import { emitNoticePosted } from '../../src/realtime/emit';
import { buildTestApp, resetAll, cookie, type TestCtx } from '../helpers/auth';
import { makeBuilding, makeUnit, makeLease, makeMaintenanceRequest } from '../helpers/factories';
import { q } from '../helpers/pg';
import { clock } from '../../src/lib/clock';
import { makeWorld, tenantOn, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * Issue #40 (V15 part): when a lease ends, the former tenant's open sockets leave the lease's `building:<id>`
 * (and `building:<id>:staff`) rooms and the `request:<id>` rooms of that lease's maintenance requests, so they get
 * no more `notice:posted` / `maintenance:updated`. A tenant who still has another live lease keeps the rooms of
 * that lease's building. Implementation hint (not asserted): call `leaveBuildingRooms(userId, buildingIds, requestIds)`
 * from the end-lease service after the transaction commits, for every former tenant user.
 */
describe('V15 #40: ending a lease removes the former tenant from building and request rooms', () => {
  let ctx: TestCtx;
  let server: http.Server;
  let realtime: Awaited<ReturnType<typeof attachRealtime>>;
  let url: string;
  const sockets: Socket[] = [];
  let w: MoveOutWorld;

  beforeAll(async () => {
    ctx = buildTestApp();
    server = http.createServer(ctx.app);
    realtime = await attachRealtime(server, {
      env: ctx.env,
      prisma: ctx.prisma,
      redis: ctx.redis,
      logger: createLogger({ isTest: true }),
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await realtime.close();
    await new Promise((r) => server.close(r));
    await ctx.close();
  });
  beforeEach(async () => {
    await resetAll(ctx);
    clock.set(TODAY_ISO);
    w = await makeWorld(ctx);
  });
  afterEach(() => {
    clock.reset();
    while (sockets.length) sockets.pop()!.close();
  });

  function open(at: string | undefined): Promise<Socket> {
    const s = connect(url, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: at ? { cookie: `bm_at=${at}` } : {},
    });
    sockets.push(s);
    return new Promise((resolve, reject) => {
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });
  }
  const joinRoom = (s: Socket, type: string, id: string) =>
    s.emitWithAck('room:join', { type, id }) as Promise<{ ok: boolean; error?: string }>;
  async function membersOf(room: string, until: (ids: string[]) => boolean): Promise<string[]> {
    let ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      ids = (await realtime.io.in(room).fetchSockets()).map((m) => m.id);
      if (until(ids)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    return ids;
  }
  const receives = (s: Socket, ev: string, ms = 400) =>
    new Promise<boolean>((resolve) => {
      const on = () => {
        clearTimeout(t);
        resolve(true);
      };
      const t = setTimeout(() => {
        s.off(ev, on);
        resolve(false);
      }, ms);
      s.once(ev, on);
    });

  it('former tenant sockets leave building:<id> and the lease request rooms; neighbours and staff stay', async () => {
    const neighbour = await (async () => {
      const unit = await makeUnit(w.org.id, w.buildingId, { label: 'A2' });
      const lease = await makeLease(w.org.id, unit, w.org.landlordUserId, { status: 'active' });
      return tenantOn(w.org.id, lease, ctx);
    })();
    const requestId = await makeMaintenanceRequest(
      w.org.id,
      w.buildingId,
      w.unitId,
      w.leaseId,
      w.tenant.userId,
    );

    const sTenant = await open(cookie(w.tenant.agent, 'bm_at'));
    const sTenant2 = await open(cookie(w.tenant.agent, 'bm_at')); // second device of the same user
    const sNeighbour = await open(cookie(neighbour.agent, 'bm_at'));
    const sCare = await open(cookie(w.caretaker.agent, 'bm_at'));
    for (const s of [sTenant, sTenant2, sNeighbour]) {
      expect(await joinRoom(s, 'building', w.buildingId)).toEqual({ ok: true });
    }
    expect(await joinRoom(sTenant, 'request', requestId)).toEqual({ ok: true });
    expect(await joinRoom(sTenant2, 'request', requestId)).toEqual({ ok: true });
    await membersOf(`building:${w.buildingId}:staff`, (ids) => ids.length >= 1);

    const res = await w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
    expect(res.status).toBe(200);

    // socketsLeave travels through the Redis adapter, so it lands asynchronously
    const inBuilding = await membersOf(
      `building:${w.buildingId}`,
      (ids) => !ids.includes(sTenant.id!) && !ids.includes(sTenant2.id!),
    );
    expect(inBuilding).not.toContain(sTenant.id!);
    expect(inBuilding).not.toContain(sTenant2.id!);
    expect(inBuilding).toContain(sNeighbour.id!);
    expect(inBuilding).not.toContain(sCare.id!); // staff sit in building:<id>:staff, not the tenant room
    expect(await membersOf(`request:${requestId}`, (ids) => ids.length === 0)).toEqual([]);
    expect(await membersOf(`building:${w.buildingId}:staff`, (ids) => ids.includes(sCare.id!))).toContain(
      sCare.id!,
    );

    // behaviour: a notice posted after move-out reaches the neighbour and staff, not the former tenant
    const got = {
      tenant: receives(sTenant, 'notice:posted'),
      tenant2: receives(sTenant2, 'notice:posted'),
      neighbour: receives(sNeighbour, 'notice:posted'),
      care: receives(sCare, 'notice:posted'),
    };
    emitNoticePosted(w.buildingId, '00000000-0000-4000-8000-0000000000aa');
    expect(await got.neighbour).toBe(true);
    expect(await got.care).toBe(true);
    expect(await got.tenant).toBe(false);
    expect(await got.tenant2).toBe(false);

    // and the former tenant cannot rejoin
    expect((await joinRoom(sTenant, 'building', w.buildingId)).ok).toBe(false);
    expect((await joinRoom(sTenant, 'request', requestId)).ok).toBe(false);
  });

  it('a tenant who still has a live lease in another building keeps that building room only', async () => {
    const bOther = await makeBuilding(w.org.id);
    const unit2 = await makeUnit(w.org.id, bOther, { label: 'B1' });
    const lease2 = await makeLease(w.org.id, unit2, w.org.landlordUserId, { status: 'active' });
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [w.org.id, lease2, w.tenant.membershipId],
    );
    const s = await open(cookie(w.tenant.agent, 'bm_at'));
    expect(await joinRoom(s, 'building', w.buildingId)).toEqual({ ok: true });
    expect(await joinRoom(s, 'building', bOther)).toEqual({ ok: true });

    expect(
      (await w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT })).status,
    ).toBe(200);

    expect(await membersOf(`building:${w.buildingId}`, (ids) => !ids.includes(s.id!))).not.toContain(s.id!);
    expect(await membersOf(`building:${bOther}`, (ids) => ids.includes(s.id!))).toContain(s.id!);
  });

  it('a rejected end (409) leaves the tenant sockets in their rooms', async () => {
    const s = await open(cookie(w.tenant.agent, 'bm_at'));
    expect(await joinRoom(s, 'building', w.buildingId)).toEqual({ ok: true });
    await q(`update leases set status='ended' where id=$1`, [w.leaseId]);
    const res = await w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
    expect(res.status).toBe(409);
    expect(await membersOf(`building:${w.buildingId}`, (ids) => ids.includes(s.id!))).toContain(s.id!);
  });
});
