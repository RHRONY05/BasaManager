import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { q, asApp, pgErrorCode } from '../helpers/pg';
import { makeOrg, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, newAgent, insertUser, loginAs, type TestCtx } from '../helpers/auth';

/**
 * V16 notifications grant (08 nit, brief V16-security): `bm_app` may only SELECT notifications and
 * UPDATE `read_at` / `updated_at`; creating them is the worker's job (bm_worker), nothing deletes them.
 *
 * Checked before writing: V15 account deletion (UsersService.deleteAccount) deletes sessions, oauth accounts,
 * push subscriptions, notification preferences and auth tokens, and tombstones the users row. It does NOT
 * delete notifications (and no api or worker code does), so DELETE is revoked here too.
 * Fixtures are inserted as bm_owner (the `q` helper).
 */
describe('V16: bm_app grants on notifications', () => {
  let ctx: TestCtx;
  let org: Org;
  let userId: string;
  let notifId: string;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    userId = (await insertUser()).id;
    notifId = (
      await q<{ id: string }>(
        `insert into notifications (org_id, user_id, type, title) values ($1, $2, 'bill.issued', 'Your bill') returning id`,
        [org.id, userId],
      )
    )[0]!.id;
  });

  const as = <T>(fn: Parameters<typeof asApp<T>>[1]) => asApp({ orgId: org.id, userId, role: 'tenant' }, fn);

  it('INSERT is denied with 42501 (own row, with or without org)', async () => {
    for (const orgId of [org.id, null]) {
      expect(
        await as((c) =>
          pgErrorCode(
            c.query(`insert into notifications (org_id, user_id, type, title) values ($1, $2, 'x', 'x')`, [
              orgId,
              userId,
            ]),
          ),
        ),
      ).toBe('42501');
    }
  });

  it('DELETE is denied with 42501 (nothing in api or worker deletes notifications; V15 account deletion does not)', async () => {
    expect(await as((c) => pgErrorCode(c.query(`delete from notifications where id = $1`, [notifId])))).toBe(
      '42501',
    );
    expect(await q(`select 1 from notifications where id = $1`, [notifId])).toHaveLength(1);
  });

  it.each(['title', 'body', 'link', 'type', 'user_id', 'org_id', 'created_at'])(
    'UPDATE of column %s is denied with 42501',
    async (col) => {
      const value =
        col === 'user_id'
          ? userId
          : col === 'org_id'
            ? org.id
            : col === 'created_at'
              ? new Date()
              : 'changed';
      expect(
        await as((c) =>
          pgErrorCode(c.query(`update notifications set ${col} = $1 where id = $2`, [value, notifId])),
        ),
      ).toBe('42501');
    },
  );

  it('UPDATE of read_at and updated_at is still allowed (and SELECT works)', async () => {
    await as(async (c) => {
      expect(
        await pgErrorCode(
          c.query(`update notifications set read_at = now(), updated_at = now() where id = $1`, [notifId]),
        ),
      ).toBeUndefined();
      const r = await c.query(`select read_at from notifications where id = $1`, [notifId]);
      expect(r.rows[0].read_at).not.toBeNull();
    });
  });

  it('the API mark-read and read-all endpoints still work end to end', async () => {
    const u = await insertUser();
    const second = (
      await q<{ id: string }>(
        `insert into notifications (user_id, type, title) values ($1, 'bill.issued', 'a') returning id`,
        [u.id],
      )
    )[0]!.id;
    await q(`insert into notifications (user_id, type, title) values ($1, 'bill.issued', 'b')`, [u.id]);
    const agent = await loginAs(newAgent(ctx), u.email, u.password);
    expect((await agent.post(`/api/notifications/${second}/read`).send({})).status).toBe(200);
    const all = await agent.post('/api/notifications/read-all').send({});
    expect(all.status).toBe(200);
    expect(all.body.data.updated).toBe(1);
    expect((await agent.get('/api/notifications/unread-count')).body.data.count).toBe(0);
  });
});
