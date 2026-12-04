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
import { makeOrg, makeBuilding } from '../helpers/factories';
import { actorIn, landlordOf } from '../helpers/roles';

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
});
