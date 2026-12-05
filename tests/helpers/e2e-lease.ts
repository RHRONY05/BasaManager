import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createVerifiedLandlord, uniqueEmail, withOwnerDb, GOOD_PASSWORD } from './e2e-auth';

/** argon2id hash of GOOD_PASSWORD, so seeded users can sign in through the UI. */
const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

export interface LeaseWorld {
  landlord: { email: string; password: string };
  tenantEmail: string;
  orgId: string;
  landlordUserId: string;
  tenantUserId: string;
  buildingId: string;
  unitId: string;
  leaseId: string;
  tenantName: string;
}

export interface LeaseWorldOptions {
  tenantName?: string;
  buildingName?: string;
  /** Deposit held in poisha (a `received` deposit entry); 0 for none. */
  depositPoisha?: number;
  monthlyRentPoisha?: number;
  /** Issued, unpaid bills as [period 'YYYY-MM-01', total poisha]. */
  unpaidBills?: Array<[string, number]>;
  /** A confirmed cash payment reference to seed (poisha 100000), if any. */
  confirmedPaymentRef?: string;
  startDate?: string;
}

/** One landlord + building + unit + active lease with a tenant, all unique, so desktop and mobile never collide. */
export async function createLeaseWorld(opts: LeaseWorldOptions = {}): Promise<LeaseWorld> {
  const landlord = await createVerifiedLandlord();
  const tenantEmail = uniqueEmail('tenant-mo');
  const tenantName = opts.tenantName ?? 'Rahim Tenant';
  const rent = opts.monthlyRentPoisha ?? 1000000;
  const deposit = opts.depositPoisha ?? 0;
  const world = { orgId: '', landlordUserId: '', tenantUserId: '', buildingId: '', unitId: '', leaseId: '' };

  await withOwnerDb(async (db) => {
    const {
      rows: [orgRow],
    } = await db.query(
      `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
      [landlord.email],
    );
    if (!orgRow) throw new Error('Landlord org not found');
    world.orgId = String(orgRow['org_id']);
    world.landlordUserId = String(orgRow['user_id']);

    const {
      rows: [tUser],
    } = await db.query(
      `insert into users (email, password_hash, full_name, email_verified_at)
       values ($1, $2, $3, now()) returning id`,
      [tenantEmail, HASHED_PW, tenantName],
    );
    world.tenantUserId = String(tUser['id']);
    const {
      rows: [tMem],
    } = await db.query(
      `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
      [world.orgId, tUser['id']],
    );
    const {
      rows: [bld],
    } = await db.query(
      `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
       values ($1, $2, 'Road 7, Gulshan', 'Gulshan', 'Dhaka', 900, 1, 10, 5) returning id`,
      [world.orgId, opts.buildingName ?? 'Moveout Tower'],
    );
    world.buildingId = String(bld['id']);
    const {
      rows: [unit],
    } = await db.query(
      `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
       values ($1, $2, '5C', 5, 'family_flat', $3, 'none') returning id`,
      [world.orgId, world.buildingId, rent],
    );
    world.unitId = String(unit['id']);
    const {
      rows: [lease],
    } = await db.query(
      `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
       values ($1, $2, $3, $4, $5, 'active', $6) returning id`,
      [world.orgId, world.unitId, opts.startDate ?? '2026-01-01', rent, deposit, world.landlordUserId],
    );
    world.leaseId = String(lease['id']);
    await db.query(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
      [world.orgId, world.leaseId, tMem['id']],
    );
    if (deposit > 0) {
      await db.query(
        `insert into deposit_entries (org_id, lease_id, kind, amount_poisha, recorded_by)
         values ($1, $2, 'received', $3, $4)`,
        [world.orgId, world.leaseId, deposit, world.landlordUserId],
      );
    }
    for (const [period, total] of opts.unpaidBills ?? []) {
      const {
        rows: [bill],
      } = await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, $3::date + 9, 'issued', $4, 0, now(), $5) returning id`,
        [world.orgId, world.leaseId, period, total, world.landlordUserId],
      );
      await db.query(
        `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1, $2, 'rent', 'Monthly Rent', $3)`,
        [world.orgId, bill['id'], total],
      );
    }
    if (opts.confirmedPaymentRef) {
      await db.query(
        `insert into payments (org_id, lease_id, amount_poisha, method, status, paid_on, reference, submitted_by, confirmed_by, confirmed_at)
         values ($1, $2, 100000, 'cash', 'confirmed', '2026-02-03', $3, $4, $5, now())`,
        [world.orgId, world.leaseId, opts.confirmedPaymentRef, world.tenantUserId, world.landlordUserId],
      );
    }
  });

  return { landlord: { email: landlord.email, password: GOOD_PASSWORD }, tenantEmail, tenantName, ...world };
}

/** Runs the worker's PDF render job once (a stub renderer, no Chromium), writing into the API's storage folder. */
export function runPdfWorkerSync(): void {
  const workerScript = [
    "import pino from 'pino';",
    "import { createPrisma } from '@bm/api/config/db';",
    "import { createRedis } from '@bm/api/config/redis';",
    "import { runRenderStatements } from './src/jobs/renderStatements.js';",
    'const prisma = createPrisma(process.env.DATABASE_WORKER_URL || process.env.DATABASE_URL);',
    'const redis = createRedis(process.env.REDIS_URL);',
    "const logger = pino({ level: 'silent' });",
    'try {',
    '  for (let i = 0; i < 10; i++) {',
    '    const stats = await runRenderStatements(',
    '      { prisma, redis, logger, env: process.env },',
    '      { renderPdf: async () => Buffer.from("%PDF-1.4\\n%e2e settlement\\n%%EOF") },',
    '    );',
    '    if (stats.claimed === 0) break;',
    '  }',
    '} finally {',
    '  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);',
    '}',
  ].join(' ');
  execFileSync('node', ['--import', 'tsx', '--input-type=module', '-e', workerScript], {
    cwd: 'apps/worker',
    // STORAGE_LOCAL_DIR is relative: point the worker (cwd apps/worker) at the folder the API serves from.
    env: {
      ...process.env,
      STORAGE_LOCAL_DIR: path.resolve(
        process.cwd(),
        'apps/api',
        process.env['STORAGE_LOCAL_DIR'] ?? '.data/test-uploads',
      ),
    },
    stdio: 'pipe',
  });
}
