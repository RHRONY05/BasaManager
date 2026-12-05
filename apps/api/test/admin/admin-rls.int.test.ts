import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { q, asApp } from '../helpers/pg';
import { makeOrgWithLease, makeBill, makePayment, makeFile, makeDocument } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { makeAdmin } from './admin-helpers';

/**
 * V14 X1/X3 SQL-level proof (mirrors rls.int.test.ts): a connection as bm_app with app.is_admin = 'true' and NO
 * org context reads the two admin views, but sees zero rows of every financial or personal table.
 * Admin power is "usage numbers and health", never money or people's documents.
 */
const FINANCIAL_AND_PERSONAL = [
  'bills',
  'bill_lines',
  'payments',
  'payment_allocations',
  'payment_intents',
  'credit_entries',
  'deposit_entries',
  'receipts',
  'leases',
  'lease_tenants',
  'maintenance_requests',
  'maintenance_events',
  'documents',
  'files',
  'notices',
  'meter_readings',
  'memberships',
  'buildings',
  'units',
  'invitations',
];

describe('V14: admin cannot read financial rows (SQL level)', () => {
  let ctx: TestCtx;
  let adminId: string;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    const w = await makeOrgWithLease();
    const bill = await makeBill(w.id, w.leaseId, { totalPoisha: 500_000 });
    void bill;
    await makePayment(w.id, w.leaseId, w.landlordUserId);
    await makeDocument(w.id, w.leaseId, w.landlordUserId);
    await makeFile(w.id, w.landlordUserId);
    adminId = (await makeAdmin(ctx)).userId;
  });

  it('the fixtures really exist (owner connection sees rows)', async () => {
    expect(Number((await q<{ n: string }>(`select count(*)::text n from bills`))[0]!.n)).toBeGreaterThan(0);
    expect(Number((await q<{ n: string }>(`select count(*)::text n from payments`))[0]!.n)).toBeGreaterThan(
      0,
    );
  });

  it.each(FINANCIAL_AND_PERSONAL)('as admin with no org, %s returns zero rows', async (table) => {
    const n = await asApp({ orgId: null, userId: adminId, role: null, isAdmin: true }, async (c) => {
      const r = await c.query(`select count(*)::int as n from ${table}`);
      return r.rows[0].n as number;
    });
    expect(n).toBe(0);
  });

  it('the admin views do return rows for the admin context, and none without it', async () => {
    const asAdmin = await asApp({ orgId: null, userId: adminId, role: null, isAdmin: true }, async (c) => ({
      orgs: (await c.query(`select * from admin_org_overview`)).rows,
      health: (await c.query(`select * from admin_health`)).rows,
    }));
    expect(asAdmin.orgs).toHaveLength(1);
    expect(asAdmin.orgs[0]).toMatchObject({
      building_count: 1,
      unit_count: 1,
      active_lease_count: 1,
      member_count: 1,
    });
    const notAdmin = await asApp({ orgId: null, userId: adminId, role: null, isAdmin: false }, async (c) => ({
      orgs: (await c.query(`select * from admin_org_overview`)).rows,
      health: (await c.query(`select * from admin_health`)).rows,
    }));
    expect(notAdmin.orgs).toEqual([]);
    expect(notAdmin.health).toEqual([]);
  });

  it('admin_outbox_counts: no rows without the admin context, one row (pending, failed) with it', async () => {
    await q(`insert into outbox (type, payload) values ('bill.issued', '{}'::jsonb)`);
    const notAdmin = await asApp(
      { orgId: null, userId: adminId, role: null, isAdmin: false },
      async (c) => (await c.query(`select * from admin_outbox_counts`)).rows,
    );
    expect(notAdmin).toEqual([]);
    const noContext = await asApp(
      null,
      async (c) => (await c.query(`select * from admin_outbox_counts`)).rows,
    );
    expect(noContext).toEqual([]);
    const asAdmin = await asApp(
      { orgId: null, userId: adminId, role: null, isAdmin: true },
      async (c) => (await c.query(`select * from admin_outbox_counts`)).rows,
    );
    expect(asAdmin).toHaveLength(1);
    expect(Object.keys(asAdmin[0]!).sort()).toEqual(['failed', 'pending']);
    expect(Number(asAdmin[0]!.pending)).toBe(1);
  });

  it('the views expose no money, payload, error or email columns', async () => {
    const cols = await q<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema='public' and table_name in ('admin_org_overview','admin_health','admin_outbox_counts')`,
    );
    for (const c of cols) {
      expect(c.column_name).not.toMatch(/poisha|amount|payload|error|email|phone|reference/);
    }
  });
});
