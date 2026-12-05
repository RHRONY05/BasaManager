import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client'; // dev dependency the lead adds
import { createLogger } from '../../src/lib/logger';
// Missing until V5 (brief V5-tests "Interface"): attachRealtime(server, deps) -> { io, close() }
import { attachRealtime } from '../../src/realtime/io';
import {
  buildTestApp,
  resetAll,
  insertUser,
  loginAs,
  cookie,
  cookiesOf,
  extractLink,
  tokenFromLink,
  latestMailTo,
  type TestAgent,
  type TestCtx,
} from '../helpers/auth';
import { makeOrg, makeBuilding, makeUnit, makeLease } from '../helpers/factories';
import { q } from '../helpers/pg';
import { emitMaintenanceUpdated } from '../../src/realtime/emit';
import { actorIn, landlordOf } from '../helpers/roles';
import { makeAdmin } from '../admin/admin-helpers';

describe('auth: socket handshake auth and session:revoked (04 Socket events)', () => {
  let ctx: TestCtx;
  let server: http.Server;
  let realtime: Awaited<ReturnType<typeof attachRealtime>>;
  let url: string;
  const sockets: Socket[] = [];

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
  beforeEach(() => resetAll(ctx));
  afterEach(() => {
    while (sockets.length) sockets.pop()!.close();
  });

  const agentOnServer = (): TestAgent => request.agent(server).set('Origin', ctx.env.APP_URL);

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
  const once = <T = unknown>(s: Socket, ev: string, ms = 3000) =>
    new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no "${ev}" within ${ms}ms`)), ms);
      s.once(ev, (v: T) => {
        clearTimeout(t);
        resolve(v);
      });
    });

  it('rejects a handshake without a valid bm_at cookie', async () => {
    await expect(open(undefined)).rejects.toBeTruthy();
    await expect(open('garbage.token.value')).rejects.toBeTruthy();
  });

  it('accepts a handshake authenticated by the bm_at cookie', async () => {
    const u = await insertUser();
    const agent = await loginAs(agentOnServer(), u.email, u.password);
    const s = await open(cookie(agent, 'bm_at'));
    expect(s.connected).toBe(true);
  });

  it('logout-all emits session:revoked to the user and disconnects their sockets, not other users', async () => {
    const u = await insertUser();
    const other = await insertUser();
    const agent = await loginAs(agentOnServer(), u.email, u.password);
    const otherAgent = await loginAs(agentOnServer(), other.email, other.password);
    const s1 = await open(cookie(agent, 'bm_at'));
    const s2 = await open(cookie(agent, 'bm_at')); // second tab
    const bystander = await open(cookie(otherAgent, 'bm_at'));

    const got = [once(s1, 'session:revoked'), once(s2, 'session:revoked')];
    const gone = [once(s1, 'disconnect'), once(s2, 'disconnect')];
    expect((await agent.post('/api/auth/logout-all')).status).toBe(200);
    expect(await Promise.all(got)).toEqual([{}, {}]);
    await Promise.all(gone);
    expect(s1.connected).toBe(false);
    expect(s2.connected).toBe(false);

    await new Promise((r) => setTimeout(r, 300));
    expect(bystander.connected).toBe(true);
  });

  it('reset-password also emits session:revoked and disconnects the old sockets', async () => {
    const u = await insertUser();
    const agent = await loginAs(agentOnServer(), u.email, u.password);
    const s = await open(cookie(agent, 'bm_at'));

    await agentOnServer().post('/api/auth/forgot-password').send({ email: u.email });
    const token = tokenFromLink(
      extractLink(await latestMailTo(u.email, { subject: /reset/i }), '/reset-password'),
    );
    const revoked = once(s, 'session:revoked');
    const disconnected = once(s, 'disconnect');
    const res = await agentOnServer()
      .post('/api/auth/reset-password')
      .send({ token, password: 'Fresh-Passw0rd-4321' });
    expect(res.status).toBe(200);
    await revoked;
    await disconnected;
    expect(s.connected).toBe(false);
  });

  it('refresh reuse detection revokes only the reused session family and keeps other device sockets connected', async () => {
    const u = await insertUser();
    const deviceA = await loginAs(agentOnServer(), u.email, u.password);
    const deviceB = await loginAs(agentOnServer(), u.email, u.password);
    const stolenA = { ...cookiesOf(deviceA) };

    const sockA = await open(cookie(deviceA, 'bm_at'));
    const sockB = await open(cookie(deviceB, 'bm_at'));

    expect((await deviceA.post('/api/auth/refresh')).status).toBe(200);

    const revokedA = once(sockA, 'session:revoked');
    const disconnectedA = once(sockA, 'disconnect');

    const replay = await request(server)
      .post('/api/auth/refresh')
      .set('Origin', ctx.env.APP_URL)
      .set('Cookie', `bm_rt=${stolenA['bm_rt']}; bm_csrf=${stolenA['bm_csrf']}`)
      .set('X-CSRF-Token', stolenA['bm_csrf']!);
    expect(replay.status).toBe(401);

    await revokedA;
    await disconnectedA;
    expect(sockA.connected).toBe(false);

    await new Promise((r) => setTimeout(r, 300));
    expect(sockB.connected).toBe(true);
  });

  it('joins org:<id> on connect for landlord and caretaker only, and removes caretaker sockets on member removal', async () => {
    const org = await makeOrg();
    const bldg = await makeBuilding(org.id);
    const landlord = await landlordOf(ctx, org);
    const caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bldg] });
    const tenant = await actorIn(ctx, org.id, 'tenant');

    const landlordSock = await open(cookie(landlord.agent, 'bm_at'));
    const caretakerSock = await open(cookie(caretaker.agent, 'bm_at'));
    const tenantSock = await open(cookie(tenant.agent, 'bm_at'));

    const orgRoom = `org:${org.id}`;
    // Wait briefly for async joinStaffOrgRooms to join org:<id> after connection
    let orgSocketIds: string[] = [];
    for (let i = 0; i < 40; i++) {
      const members = await realtime.io.in(orgRoom).fetchSockets();
      orgSocketIds = members.map((m) => m.id);
      if (orgSocketIds.length >= 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(orgSocketIds).toContain(landlordSock.id);
    expect(orgSocketIds).toContain(caretakerSock.id);
    expect(orgSocketIds).not.toContain(tenantSock.id);

    const landlordEvt = once<{ billId: string }>(landlordSock, 'bill:updated');
    const caretakerEvt = once<{ billId: string }>(caretakerSock, 'bill:updated');
    let tenantGotBillUpdate = false;
    tenantSock.once('bill:updated', () => {
      tenantGotBillUpdate = true;
    });

    realtime.io.to(orgRoom).emit('bill:updated', { billId: 'b-org-1', status: 'issued' });
    expect(await landlordEvt).toEqual({ billId: 'b-org-1', status: 'issued' });
    expect(await caretakerEvt).toEqual({ billId: 'b-org-1', status: 'issued' });
    await new Promise((r) => setTimeout(r, 100));
    expect(tenantGotBillUpdate).toBe(false);

    // Removing caretaker leaves org:<id> and disconnects their sockets
    const caretakerDisconnected = once(caretakerSock, 'disconnect');
    const delRes = await landlord.agent.delete(`/api/org/members/${caretaker.membershipId}`);
    expect([200, 204]).toContain(delRes.status);
    await caretakerDisconnected;

    const afterMembers = await realtime.io.in(orgRoom).fetchSockets();
    const afterIds = afterMembers.map((m) => m.id);
    expect(afterIds).not.toContain(caretakerSock.id);
    expect(afterIds).toContain(landlordSock.id);
  });

  /**
   * Socket ids in a room, polled until `until` holds (default: at least `min` members). Staff rooms are joined
   * asynchronously after connect, and adapter-wide joins/leaves travel through Redis.
   */
  async function membersOf(
    room: string,
    until: number | ((ids: string[]) => boolean) = 0,
  ): Promise<string[]> {
    const done = typeof until === 'number' ? (ids: string[]) => ids.length >= until : until;
    let ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      ids = (await realtime.io.in(room).fetchSockets()).map((m) => m.id);
      if (done(ids)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    return ids;
  }
  const joinRoom = (s: Socket, type: string, id: string) =>
    s.emitWithAck('room:join', { type, id }) as Promise<{ ok: boolean; error?: string }>;
  /** Resolves true if the socket receives `ev` within `ms`. */
  const receives = (s: Socket, ev: string, ms = 300) =>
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

  describe('#36 staff rooms: tenant and cross-building isolation', () => {
    it('a tenant in building:<id> does not receive another tenant maintenance:updated; staff of that building do', async () => {
      const org = await makeOrg();
      const bA = await makeBuilding(org.id);
      const bB = await makeBuilding(org.id);
      const landlord = await landlordOf(ctx, org);
      const careA = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bA] });
      const careB = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bB] });
      const t1 = await actorIn(ctx, org.id, 'tenant');
      const t2 = await actorIn(ctx, org.id, 'tenant');
      const l1 = await makeLease(org.id, await makeUnit(org.id, bA), org.landlordUserId);
      const l2 = await makeLease(org.id, await makeUnit(org.id, bA), org.landlordUserId);
      for (const [l, t] of [
        [l1, t1],
        [l2, t2],
      ] as const) {
        await q(
          `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
          [org.id, l, t.membershipId],
        );
      }

      const sLandlord = await open(cookie(landlord.agent, 'bm_at'));
      const sCareA = await open(cookie(careA.agent, 'bm_at'));
      const sCareB = await open(cookie(careB.agent, 'bm_at'));
      const sT1 = await open(cookie(t1.agent, 'bm_at'));
      expect(await joinRoom(sT1, 'building', bA)).toEqual({ ok: true });
      expect(await membersOf(`org:${org.id}:landlord`, 1)).toEqual([sLandlord.id]);
      expect(await membersOf(`building:${bA}:staff`, 1)).toEqual([sCareA.id]);
      // staff rooms are server-joined only: room:join accepts building|request types, nothing else
      expect((await joinRoom(sT1, 'building:staff', bA)).ok).toBe(false);

      const got = {
        landlord: receives(sLandlord, 'maintenance:updated'),
        careA: receives(sCareA, 'maintenance:updated'),
        careB: receives(sCareB, 'maintenance:updated'),
        t1: receives(sT1, 'maintenance:updated'),
      };
      // a request of t2 in building A
      emitMaintenanceUpdated({
        orgId: org.id,
        requestId: '00000000-0000-4000-8000-0000000000aa',
        buildingId: bA,
        status: 'assigned',
        eventId: '00000000-0000-4000-8000-0000000000bb',
      });
      expect(await got.landlord).toBe(true);
      expect(await got.careA).toBe(true);
      expect(await got.careB).toBe(false);
      expect(await got.t1).toBe(false);
    });

    it('a caretaker of building A does not receive bill/payment events of building B', async () => {
      const org = await makeOrg();
      const bA = await makeBuilding(org.id);
      const bB = await makeBuilding(org.id);
      const landlord = await landlordOf(ctx, org);
      const careA = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bA] });
      const careB = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bB] });
      const sLandlord = await open(cookie(landlord.agent, 'bm_at'));
      const sCareA = await open(cookie(careA.agent, 'bm_at'));
      const sCareB = await open(cookie(careB.agent, 'bm_at'));
      await membersOf(`building:${bA}:staff`, 1);
      await membersOf(`building:${bB}:staff`, 1);
      await membersOf(`org:${org.id}:landlord`, 1);

      const got = {
        landlord: receives(sLandlord, 'payment:updated'),
        careA: receives(sCareA, 'payment:updated'),
        careB: receives(sCareB, 'payment:updated'),
      };
      // the rooms the worker uses for a payment on a lease in building B (deliverOutbox `staffRooms`)
      realtime.io
        .to([`org:${org.id}:landlord`, `building:${bB}:staff`])
        .emit('payment:updated', { paymentId: 'p-1', status: 'confirmed' });
      expect(await got.landlord).toBe(true);
      expect(await got.careB).toBe(true);
      expect(await got.careA).toBe(false);
    });

    it('#40: unassigning a caretaker moves their open sockets out of that building staff room', async () => {
      const org = await makeOrg();
      const bA = await makeBuilding(org.id);
      const bB = await makeBuilding(org.id);
      const landlord = await landlordOf(ctx, org);
      const care = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bA] });
      const sCare = await open(cookie(care.agent, 'bm_at'));
      expect(await membersOf(`building:${bA}:staff`, 1)).toEqual([sCare.id]);

      const res = await landlord.agent
        .put(`/api/org/members/${care.membershipId}/buildings`)
        .send({ buildingIds: [bB] });
      expect(res.status).toBe(200);
      // socketsLeave/socketsJoin go through the Redis adapter, so the change lands asynchronously
      expect(await membersOf(`building:${bA}:staff`, (ids) => ids.length === 0)).toEqual([]);
      expect(await membersOf(`building:${bB}:staff`, 1)).toEqual([sCare.id]);
      expect(await joinRoom(sCare, 'building', bA)).toEqual({ ok: false, error: 'Forbidden' });
    });
  });

  describe('V14 review S3: a suspended organisation has no realtime rooms', () => {
    async function suspendedWorld() {
      const org = await makeOrg();
      const bldg = await makeBuilding(org.id);
      const unit = await makeUnit(org.id, bldg);
      const landlord = await landlordOf(ctx, org);
      const tenant = await actorIn(ctx, org.id, 'tenant');
      const lease = await makeLease(org.id, unit, org.landlordUserId);
      await q(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
        [org.id, lease, tenant.membershipId],
      );
      const { agent: admin } = await makeAdmin(ctx);
      return { org, bldg, landlord, tenant, admin };
    }

    it('suspending evicts open sockets from the org, landlord and building rooms and refuses a rejoin', async () => {
      const { org, bldg, landlord, tenant, admin } = await suspendedWorld();
      const lSock = await open(cookie(landlord.agent, 'bm_at'));
      const tSock = await open(cookie(tenant.agent, 'bm_at'));
      await membersOf(`org:${org.id}:landlord`, 1);
      expect(await joinRoom(lSock, 'building', bldg)).toEqual({ ok: true });
      expect(await joinRoom(tSock, 'building', bldg)).toEqual({ ok: true });
      expect(await membersOf(`building:${bldg}`, 2)).toHaveLength(2);

      const res = await admin
        .post(`/api/admin/orgs/${org.id}/suspend`)
        .send({ reason: 'Unpaid subscription' });
      expect(res.status).toBe(200);

      expect(await membersOf(`org:${org.id}`, (ids) => ids.length === 0)).toEqual([]);
      expect(await membersOf(`org:${org.id}:landlord`, (ids) => ids.length === 0)).toEqual([]);
      expect(await membersOf(`building:${bldg}`, (ids) => ids.length === 0)).toEqual([]);
      expect(await joinRoom(lSock, 'building', bldg)).toEqual({ ok: false, error: 'Forbidden' });
      expect(await joinRoom(tSock, 'building', bldg)).toEqual({ ok: false, error: 'Forbidden' });
      expect(lSock.connected).toBe(true); // still connected: the user's other orgs keep working
    });

    it('a member who connects while the org is suspended joins no org rooms', async () => {
      const { org, bldg, landlord } = await suspendedWorld();
      await q(`update organizations set status = 'suspended' where id = $1`, [org.id]);
      const lSock = await open(cookie(landlord.agent, 'bm_at'));
      await new Promise((r) => setTimeout(r, 200));
      expect(await membersOf(`org:${org.id}`)).toEqual([]);
      expect(await joinRoom(lSock, 'building', bldg)).toEqual({ ok: false, error: 'Forbidden' });
      // reactivated: rejoin works again
      await q(`update organizations set status = 'active' where id = $1`, [org.id]);
      expect(await joinRoom(lSock, 'building', bldg)).toEqual({ ok: true });
    });
  });

  it('#42: a handshake from a foreign Origin is refused even with a valid cookie', async () => {
    const u = await insertUser();
    const agent = await loginAs(agentOnServer(), u.email, u.password);
    const at = cookie(agent, 'bm_at')!;
    const connectWithOrigin = (origin: string) => {
      const s = connect(url, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { cookie: `bm_at=${at}`, origin },
      });
      sockets.push(s);
      return new Promise<Socket>((resolve, reject) => {
        s.once('connect', () => resolve(s));
        s.once('connect_error', reject);
      });
    };
    await expect(connectWithOrigin('https://docs.basamanager.rhrony05.me')).rejects.toBeTruthy();
    expect((await connectWithOrigin(ctx.env.APP_URL)).connected).toBe(true);
  });
});
