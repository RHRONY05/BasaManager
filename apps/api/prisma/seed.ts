/**
 * Dev/staging demo data (03-DATABASE.md "Seed"): `pnpm db:seed`.
 *
 * V4 creates the skeleton: users, the demo org "Rahman Properties", memberships, 2 buildings in Chattogram
 * (Rahman Villa = submeter, Rahman Tower = prepaid), 10 units with their fixed charges, and the caretaker's
 * building assignment. Leases (V7), 3 months of bills (V8), payments of every method incl. one pending claim
 * (V9/V10), 5 maintenance requests (V12) and 2 notices (V13) are added through the domain/app services.
 *
 * Runs as bm_app (`DATABASE_URL`) so RLS applies. Idempotent and additive: every section creates what is missing
 * by its natural key and skips what exists (users by email, org by slug, members by user, buildings by name, units
 * by label, live lease per unit, notices by title, readings by unit+month, bills by lease+month, payments by
 * bill state (below), requests by lease+title). Nothing is ever updated or deleted, so re-running on a partly
 * seeded org (e.g. one left by a failed run) fills in the rest, and a complete org is left untouched.
 * What "keep" means: an existing row is used as it is and never changed. In particular the seed does not attach
 * tenants to a lease it did not create, adds fixed charges only to units it creates, and issues only the draft bills
 * of its own leases (one at a time). A payment is recorded only when the lease's bill for that month is issued with
 * nothing paid, the open balance covers it, and no payment of the same lease/date/amount/method exists in any state
 * but rejected; the one pending claim follows the same bill-state rule.
 * A missing reading is restored from the issued bill's own electricity line (an error if there is none).
 * `runGeneration` still drafts a bill for every active or notice lease in the two seed buildings (the service cannot filter).
 * Refuses to run when APP_ENV=prod. Password: `SEED_PASSWORD`.
 *
 * ── Hand-computed Landlord Dashboard figures for Rahman Properties (current seed month m2) ─────────
 * Anchor clock: m2 = current Asia/Dhaka month from `clock.now()`; m1 = m2 - 1; m0 = m2 - 2.
 * Lease startDate = `${m0}-01` so prorationFactor = 1 for all 3 seeded months.
 *
 * Monthly billed per lease (identical in m0, m1, m2):
 *   Rahman Villa (electricityRate = 900 poisha/kWh, fixed charges = 268,000 poisha):
 *     - 1A: 1,200,000 + 268,000 + (120 * 900) = 1,576,000 poisha
 *     - 1B: 1,200,000 + 268,000 + (100 * 900) = 1,558,000 poisha
 *     - 2A: 1,400,000 + 268,000 + (150 * 900) = 1,803,000 poisha
 *     - 2B: 1,400,000 + 268,000 + (110 * 900) = 1,767,000 poisha
 *     - 3A: 1,500,000 + 268,000 + (160 * 900) = 1,912,000 poisha
 *   Rahman Tower (prepaid meters = 0 electricity line):
 *     - G-Shop: 2,000,000 + 150,000 = 2,150,000 poisha
 *     - 2A:     1,800,000 + 210,000 = 2,010,000 poisha
 *     - 3A:     1,000,000 + 210,000 = 1,210,000 poisha
 *
 * Summary for current seed month (m2):
 *   - billedPoisha:      13,986,000 (৳139,860.00)  [m0: 13,986,000 · m1: 13,986,000 · m2: 13,986,000]
 *   - collectedPoisha:    2,576,000 (৳25,760.00)   [Villa 1A 1,576,000 + Tower G-Shop 1,000,000;
 *                                                   m0 collected: 13,986,000 · m1 collected: 12,218,000]
 *   - outstandingPoisha: 13,178,000 (৳131,780.00)  [m1 arrears 1,768,000 (1B 758,000 + T2A 1,010,000)
 *                                                   + m2 unpaid 11,410,000; pending_claim excluded]
 *   - overdueCount:       2 on Dhaka days 1..7 (m1 Villa 1B due m1-10 & Tower 2A due m1-07);
 *                         5 on days 8..10 (+ 3 unpaid m2 Tower bills due m2-07);
 *                         9 on days 11+   (+ 4 unpaid m2 Villa bills due m2-10)
 *   - occupancy:          { occupiedUnits: 8, totalUnits: 10 } (Villa 3B & Tower 4-R1 vacant)
 *   - openRequests:       { urgent: 2, normal: 1, low: 0, total: 3 }
 *                         (open: Tower 2A normal · assigned: Villa 1A urgent · in_progress: Villa 1B urgent;
 *                          resolved/closed excluded)
 *   - pendingClaims:      1 (Villa 2A bKash claim for 1,803,000 poisha, unconfirmed)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import { z } from 'zod';
import { newId } from '@bm/shared/ids';
import { createPrisma, type Db, type TenantCtx } from '../src/config/db';
import { clock, getDhakaDateString } from '../src/lib/clock';
import { NoticesService } from '../src/modules/notices/notices.service';
import {
  ensureBuilding,
  ensureCaretaker,
  ensureLease,
  ensureMember,
  ensureOrg,
  ensureUnit,
  seedBillingAndPayments,
  seedMaintenanceRequests,
  tally,
  type SeedReport,
  upsertUser,
  VILLA_MOVE_IN_READINGS,
  type BuildingInput,
  type UnitInput,
} from './seed-repo';

const seedEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SEED_PASSWORD: z.string().min(10, 'SEED_PASSWORD must be at least 10 characters (02 password rule)'),
  APP_ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
});

const say = (line: string): void => {
  process.stdout.write(`db:seed: ${line}\n`);
};

export const DEMO_ORG_SLUG = 'rahman-properties';
const taka = (n: number): bigint => BigInt(Math.round(n * 100));

function shiftMonth(monthStr: string, deltaMonths: number): string {
  const [y, m] = monthStr.split('-').map(Number);
  const total = y! * 12 + (m! - 1) + deltaMonths;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
}

const TENANTS = [
  'Farhana Akter',
  'Mizanur Rahman',
  'Nusrat Jahan',
  'Tanvir Hasan',
  'Sharmin Sultana',
  'Arif Chowdhury',
  'Rumana Begum',
  'Sajid Karim',
] as const;

const VILLA: BuildingInput = {
  name: 'Rahman Villa',
  address: 'House 12, Road 3',
  area: 'Khulshi',
  city: 'Chattogram',
  lat: 22.3569,
  lng: 91.8079,
  billDay: 1,
  dueDay: 10,
  graceDays: 2,
  lateFeeType: 'percent',
  lateFeeValue: 500, // 5 %
  electricityRatePoisha: 900, // ৳9.00 per unit
};

const TOWER: BuildingInput = {
  name: 'Rahman Tower',
  address: '45 CDA Avenue',
  area: 'Nasirabad',
  city: 'Chattogram',
  lat: 22.3667,
  lng: 91.8233,
  billDay: 1,
  dueDay: 7,
  graceDays: 0,
  lateFeeType: 'flat',
  lateFeeValue: 50000, // ৳500
  electricityRatePoisha: 0, // prepaid meters: the tenant pays the utility directly
};

const villaCharges = [
  { name: 'Service charge', amountPoisha: taka(1000) },
  { name: 'Water', amountPoisha: taka(500) },
  { name: 'Gas', amountPoisha: taka(1080) },
  { name: 'Garbage', amountPoisha: taka(100) },
];
const towerCharges = [
  { name: 'Service charge', amountPoisha: taka(1500) },
  { name: 'Lift', amountPoisha: taka(500) },
  { name: 'Garbage', amountPoisha: taka(100) },
];

const VILLA_UNITS: UnitInput[] = [
  { label: '1A', floor: 1, type: 'family_flat', rentPoisha: taka(12000), electricityMode: 'submeter', charges: villaCharges },
  { label: '1B', floor: 1, type: 'family_flat', rentPoisha: taka(12000), electricityMode: 'submeter', charges: villaCharges },
  { label: '2A', floor: 2, type: 'family_flat', rentPoisha: taka(14000), electricityMode: 'submeter', charges: villaCharges },
  { label: '2B', floor: 2, type: 'family_flat', rentPoisha: taka(14000), electricityMode: 'submeter', charges: villaCharges },
  { label: '3A', floor: 3, type: 'family_flat', rentPoisha: taka(15000), electricityMode: 'submeter', charges: villaCharges },
  { label: '3B', floor: 3, type: 'bachelor_flat', rentPoisha: taka(9000), electricityMode: 'submeter', charges: villaCharges },
]; // prettier-ignore

const TOWER_UNITS: UnitInput[] = [
  { label: 'G-Shop', floor: 0, type: 'shop', rentPoisha: taka(20000), electricityMode: 'prepaid', charges: [towerCharges[0]!] },
  { label: '2A', floor: 2, type: 'family_flat', rentPoisha: taka(18000), electricityMode: 'prepaid', charges: towerCharges },
  { label: '3A', floor: 3, type: 'bachelor_flat', rentPoisha: taka(10000), electricityMode: 'prepaid', charges: towerCharges },
  { label: '4-R1', floor: 4, type: 'room', rentPoisha: taka(5000), electricityMode: 'prepaid', charges: towerCharges },
]; // prettier-ignore

export interface SeedOptions {
  databaseUrl?: string;
  password?: string;
  appEnv?: 'dev' | 'test' | 'staging' | 'prod';
  db?: Db;
}

export async function runSeed(options: SeedOptions = {}): Promise<void> {
  const appEnv = options.appEnv ?? (process.env.APP_ENV as SeedOptions['appEnv'] | undefined) ?? 'dev';
  if (appEnv === 'prod') {
    throw new Error('db:seed refuses to run with APP_ENV=prod (demo data is dev/staging only)');
  }

  const password = options.password ?? process.env.SEED_PASSWORD;
  if (!password || password.length < 10) {
    throw new Error('SEED_PASSWORD must be at least 10 characters (02 password rule)');
  }

  const ownsDb = !options.db;
  const db = options.db ?? createPrisma(options.databaseUrl ?? process.env.DATABASE_URL ?? '');
  try {
    const now = clock.now();
    // 02 "Auth": argon2id m=19456, t=2, p=1. One hash for every demo user (same password).
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    const user = (email: string, fullName: string, isPlatformAdmin = false) =>
      upsertUser(db, { email, fullName, passwordHash, isPlatformAdmin }, now);

    const landlordId = await user('landlord@demo.test', 'Abdur Rahman');
    const caretakerId = await user('caretaker@demo.test', 'Jamal Uddin');
    const tenantIds: string[] = [];
    for (const [i, name] of TENANTS.entries()) tenantIds.push(await user(`tenant${i + 1}@demo.test`, name));
    await user('admin@demo.test', 'Platform Admin', true);
    const userCount = 3 + tenantIds.length;

    // Is the demo org already there (possibly only partly seeded)? Only an admin context can look across orgs.
    const existing = await db.$tx({ orgId: null, userId: landlordId, role: null, isAdmin: true }, (tx) =>
      tx.organization.findUnique({ where: { slug: DEMO_ORG_SLUG }, select: { id: true } }),
    );
    if (existing) say(`"${DEMO_ORG_SLUG}" exists (${existing.id}); adding whatever is missing.`);

    const report: SeedReport = {};
    // The new org's id must be the transaction's app.org_id, or the org_self_insert policy refuses the insert.
    const orgId = existing?.id ?? newId();
    const seedContext = await db.$tx({ orgId, userId: landlordId, role: 'landlord' }, async (tx) => {
      tally(report, 'organization', !existing);
      if (!existing) {
        await ensureOrg(tx, {
          id: orgId,
          name: 'Rahman Properties',
          slug: DEMO_ORG_SLUG,
          isDemo: true,
          createdBy: landlordId,
        });
      }
      const landlordMembership = await ensureMember(tx, orgId, landlordId, 'landlord', report);
      const caretakerMembership = await ensureMember(tx, orgId, caretakerId, 'caretaker', report);
      const tenantMemberships: string[] = [];
      for (const id of tenantIds) {
        tenantMemberships.push(await ensureMember(tx, orgId, id, 'tenant', report));
      }

      const villaId = await ensureBuilding(tx, orgId, VILLA, report);
      const towerId = await ensureBuilding(tx, orgId, TOWER, report);
      const villaUnitIds: string[] = [];
      for (const u of VILLA_UNITS) villaUnitIds.push(await ensureUnit(tx, orgId, villaId, u, report));
      const towerUnitIds: string[] = [];
      for (const u of TOWER_UNITS) towerUnitIds.push(await ensureUnit(tx, orgId, towerId, u, report));
      await ensureCaretaker(tx, orgId, caretakerMembership, villaId, report);

      // V7: 8 active leases across the 10 units (5 in Villa, 3 in Tower; Villa 3B & Tower 4-R1 vacant)
      const currentMonth = getDhakaDateString(now).slice(0, 7);
      const seedMonths: [string, string, string] = [
        shiftMonth(currentMonth, -2),
        shiftMonth(currentMonth, -1),
        currentMonth,
      ];
      const startDate = new Date(`${seedMonths[0]}-01T00:00:00.000Z`);
      const leaseFor = (
        building: 'villa' | 'tower',
        unitIdx: number,
        tenantIdx: number,
        depositMonths: bigint,
        householdSize: number,
        charges: UnitInput['charges'],
        moveInReading?: number,
      ) => {
        const unit = (building === 'villa' ? VILLA_UNITS : TOWER_UNITS)[unitIdx]!;
        const unitIds = building === 'villa' ? villaUnitIds : towerUnitIds;
        return ensureLease(
          tx,
          orgId,
          {
          unitId: unitIds[unitIdx]!,
          tenantMembershipId: tenantMemberships[tenantIdx]!,
          tenantUserId: tenantIds[tenantIdx]!,
          startDate,
          monthlyRentPoisha: unit.rentPoisha,
          depositPoisha: unit.rentPoisha * depositMonths,
          householdSize,
          status: 'active',
          moveInReading,
          createdBy: landlordId,
          charges,
          },
          report,
        );
      };
      const villaLeases = [
        await leaseFor('villa', 0, 0, 2n, 3, villaCharges, VILLA_MOVE_IN_READINGS[0]),
        await leaseFor('villa', 1, 1, 2n, 4, villaCharges, VILLA_MOVE_IN_READINGS[1]),
        await leaseFor('villa', 2, 2, 2n, 2, villaCharges, VILLA_MOVE_IN_READINGS[2]),
        await leaseFor('villa', 3, 3, 2n, 5, villaCharges, VILLA_MOVE_IN_READINGS[3]),
        await leaseFor('villa', 4, 4, 2n, 3, villaCharges, VILLA_MOVE_IN_READINGS[4]),
      ];
      const towerLeases = [
        await leaseFor('tower', 0, 5, 3n, 1, [towerCharges[0]!]),
        await leaseFor('tower', 1, 6, 2n, 4, towerCharges),
        await leaseFor('tower', 2, 7, 2n, 2, towerCharges),
      ];

      return { landlordMembership, caretakerMembership, villaId, towerId, seedMonths, villaLeases, towerLeases };
    }, { timeout: 30_000 }); // prettier-ignore

    // V13: 2 building notices created through NoticesService (one pinned in Villa, one timed in Tower).
    const noticesService = new NoticesService(db);
    const landlordCtx: TenantCtx = { orgId, userId: landlordId, role: 'landlord', isAdmin: false };
    const noticeExists = (buildingId: string, title: string) =>
      db.$tx(landlordCtx, (tx) =>
        tx.notice.findFirst({ where: { orgId, buildingId, title, deletedAt: null }, select: { id: true } }),
      );
    const villaNoticeMissing = !(await noticeExists(seedContext.villaId, 'Water tank cleaning this Friday'));
    tally(report, 'notices', villaNoticeMissing);
    if (villaNoticeMissing)
      await noticesService.createNotice(landlordCtx, seedContext.landlordMembership, {
        buildingId: seedContext.villaId,
        title: 'Water tank cleaning this Friday',
        body: 'Overhead tank cleaning runs 9:00 AM to 1:00 PM on Friday. Please store water beforehand.',
        pinned: true,
      });
    const towerNoticeMissing = !(await noticeExists(seedContext.towerId, 'Generator servicing next Tuesday'));
    tally(report, 'notices', towerNoticeMissing);
    if (towerNoticeMissing)
      await noticesService.createNotice(landlordCtx, seedContext.landlordMembership, {
        buildingId: seedContext.towerId,
        title: 'Generator servicing next Tuesday',
        body: 'Backup generator load test from 11:00 AM to 12:30 PM; brief transfer switch interruption expected.',
        pinned: false,
        expiresAt: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
      });

    await seedBillingAndPayments(db, {
      orgId,
      landlordUserId: landlordId,
      landlordMembershipId: seedContext.landlordMembership,
      villaId: seedContext.villaId,
      towerId: seedContext.towerId,
      months: seedContext.seedMonths,
      villaLeases: seedContext.villaLeases,
      towerLeases: seedContext.towerLeases,
      report,
    });

    await seedMaintenanceRequests(db, {
      orgId,
      landlordUserId: landlordId,
      landlordMembershipId: seedContext.landlordMembership,
      caretakerUserId: caretakerId,
      caretakerMembershipId: seedContext.caretakerMembership,
      villaLeases: seedContext.villaLeases,
      towerLeases: seedContext.towerLeases,
      report,
    });

    const lines = Object.entries(report).map(([k, r]) => `${k}: ${r.created} created, ${r.skipped} kept`);
    say(`${existing ? 'completed' : 'created'} "Rahman Properties" (${orgId}); ${userCount} users upserted.`);
    for (const line of lines) say(`  ${line}`);
  } finally {
    if (ownsDb) {
      await db.$disconnect();
    }
  }
}

function isSameScript(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : null;
const selfFile = path.resolve(fileURLToPath(import.meta.url));
const isEntrypoint = entryFile !== null && isSameScript(entryFile, selfFile);

if (isEntrypoint) {
  const seedEnv = seedEnvSchema.parse(process.env);
  await runSeed({
    databaseUrl: seedEnv.DATABASE_URL,
    password: seedEnv.SEED_PASSWORD,
    appEnv: seedEnv.APP_ENV,
  });
}
