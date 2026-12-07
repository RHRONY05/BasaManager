import type { Tx } from '../src/config/db';
import type { Db } from '../src/config/db';
import type { ElectricityMode, LateFeeType, MembershipRole, UnitType } from '../src/generated/prisma/client';
import { hashPassword } from '../src/lib/passwords';
import { BillingService } from '../src/modules/billing/billing.service';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service';
import { PaymentsService } from '../src/modules/payments/payments.service';

/**
 * Thin repository functions the dev seed uses while the real services don't exist yet (V4).
 * Each later task replaces the matching function here with a call to its service, so the seed also tests
 * the services (03-DATABASE.md "Seed"):
 *   V5 auth → upsertUser · V6 organisations/buildings/units/staff → createOrg, addMember, createBuilding,
 *   createUnit, assignCaretaker · V7 leases → leases + lease tenants · V8 billing → 3 months of bills ·
 *   V9 manual payments (every method, one pending claim) · V12 maintenance (5 requests) · V13 notices (2).
 * Org-owned writes go through `db.$tx` as bm_app, so RLS applies to the seed exactly as to the API.
 */

export async function upsertUser(
  db: Db,
  u: {
    email: string;
    fullName: string;
    password?: string;
    passwordHash?: string;
    phone?: string;
    isPlatformAdmin?: boolean;
  },
  now: Date,
): Promise<string> {
  let hash = u.passwordHash;
  if (!hash && u.password) {
    hash = await hashPassword(u.password);
  }

  const row = await db.user.upsert({
    where: { email: u.email },
    update: {},
    create: {
      email: u.email,
      fullName: u.fullName,
      passwordHash: hash ?? null,
      phone: u.phone ?? null,
      isPlatformAdmin: u.isPlatformAdmin ?? false,
      emailVerifiedAt: now,
    },
    select: { id: true },
  });
  return row.id;
}

/**
 * Every `ensure*` function below is "create what is missing, keep what exists": it looks the row up by its natural
 * key and creates it only when absent. Nothing is updated or deleted, so re-running the seed on a partly seeded
 * organisation fills the gaps and a second run changes nothing.
 */

export async function ensureOrg(
  tx: Tx,
  o: { id: string; name: string; slug: string; isDemo: boolean; createdBy: string },
): Promise<void> {
  await tx.organization.create({ data: o });
}

export async function ensureMember(
  tx: Tx,
  orgId: string,
  userId: string,
  role: MembershipRole,
): Promise<string> {
  const found = await tx.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    select: { id: true },
  });
  if (found) return found.id;
  const m = await tx.membership.create({ data: { orgId, userId, role }, select: { id: true } });
  return m.id;
}

export type BuildingInput = {
  name: string;
  address: string;
  area: string;
  city: string;
  lat: number;
  lng: number;
  billDay: number;
  dueDay: number;
  graceDays: number;
  lateFeeType: LateFeeType;
  lateFeeValue: number;
  electricityRatePoisha: number;
};

export async function ensureBuilding(tx: Tx, orgId: string, b: BuildingInput): Promise<string> {
  const found = await tx.building.findFirst({ where: { orgId, name: b.name }, select: { id: true } });
  if (found) return found.id;
  const row = await tx.building.create({ data: { orgId, ...b }, select: { id: true } });
  return row.id;
}

export type UnitInput = {
  label: string;
  floor: number;
  type: UnitType;
  rentPoisha: bigint;
  electricityMode: ElectricityMode;
  charges: { name: string; amountPoisha: bigint }[];
};

export async function ensureUnit(tx: Tx, orgId: string, buildingId: string, u: UnitInput): Promise<string> {
  const found = await tx.unit.findFirst({
    where: { orgId, buildingId, label: u.label },
    select: { id: true },
  });
  const id =
    found?.id ??
    (
      await tx.unit.create({
        data: {
          orgId,
          buildingId,
          label: u.label,
          floor: u.floor,
          type: u.type,
          defaultRentPoisha: u.rentPoisha,
          electricityMode: u.electricityMode,
        },
        select: { id: true },
      })
    ).id;

  if (u.charges.length > 0) {
    // (org, unit, name) is unique: existing charges are skipped, missing ones are added.
    await tx.unitCharge.createMany({
      data: u.charges.map((c) => ({ orgId, unitId: id, name: c.name, amountPoisha: c.amountPoisha })),
      skipDuplicates: true,
    });
  }
  return id;
}

export async function ensureCaretaker(
  tx: Tx,
  orgId: string,
  membershipId: string,
  buildingId: string,
): Promise<void> {
  await tx.caretakerBuilding.createMany({
    data: [{ orgId, membershipId, buildingId }],
    skipDuplicates: true,
  });
}

export type LeaseSeedInput = {
  unitId: string;
  tenantMembershipId: string;
  tenantUserId: string;
  startDate: Date;
  monthlyRentPoisha: bigint;
  depositPoisha: bigint;
  householdSize: number;
  status: 'active';
  moveInReading?: number;
  createdBy: string;
  charges: { name: string; amountPoisha: bigint }[];
};

export interface SeededLease {
  leaseId: string;
  unitId: string;
  userId: string;
  membershipId: string;
}

/**
 * A unit has at most one live lease (pending, active or notice). If it already has one, that lease and its primary
 * tenant are used as they are; otherwise the seed lease is created.
 */
export async function ensureLease(tx: Tx, orgId: string, l: LeaseSeedInput): Promise<SeededLease> {
  const live = await tx.lease.findFirst({
    where: { orgId, unitId: l.unitId, status: { in: ['pending', 'active', 'notice'] } },
    select: {
      id: true,
      tenants: {
        where: { isPrimary: true },
        select: { membershipId: true, membership: { select: { userId: true } } },
      },
    },
  });
  if (live) {
    let primary = live.tenants[0];
    if (!primary) {
      await tx.leaseTenant.create({
        data: { orgId, leaseId: live.id, membershipId: l.tenantMembershipId, isPrimary: true },
      });
      primary = { membershipId: l.tenantMembershipId, membership: { userId: l.tenantUserId } };
    }
    return {
      leaseId: live.id,
      unitId: l.unitId,
      userId: primary.membership.userId,
      membershipId: primary.membershipId,
    };
  }

  const lease = await tx.lease.create({
    data: {
      orgId,
      unitId: l.unitId,
      startDate: l.startDate,
      monthlyRentPoisha: l.monthlyRentPoisha,
      depositPoisha: l.depositPoisha,
      householdSize: l.householdSize,
      status: l.status,
      moveInReading: l.moveInReading ?? null,
      createdBy: l.createdBy,
    },
    select: { id: true },
  });

  if (l.charges.length > 0) {
    await tx.leaseCharge.createMany({
      data: l.charges.map((c) => ({ orgId, leaseId: lease.id, name: c.name, amountPoisha: c.amountPoisha })),
    });
  }
  await tx.leaseTenant.create({
    data: { orgId, leaseId: lease.id, membershipId: l.tenantMembershipId, isPrimary: true },
  });
  return { leaseId: lease.id, unitId: l.unitId, userId: l.tenantUserId, membershipId: l.tenantMembershipId };
}

export interface MaintenanceSeedInput {
  orgId: string;
  landlordUserId: string;
  landlordMembershipId: string;
  caretakerUserId: string;
  caretakerMembershipId: string;
  villaLeases: Array<{ leaseId: string; userId: string; membershipId: string }>;
  towerLeases: Array<{ leaseId: string; userId: string; membershipId: string }>;
}

/**
 * Seeds 5 maintenance requests across all 5 statuses (`open`, `assigned`, `in_progress`, `resolved`,
 * `closed`) through the real MaintenanceService so RLS, domain transitions, events and outbox are exercised.
 */
export async function seedMaintenanceRequests(db: Db, input: MaintenanceSeedInput): Promise<void> {
  const maintenance = new MaintenanceService(db);
  const landlordCtx = {
    orgId: input.orgId,
    userId: input.landlordUserId,
    role: 'landlord' as const,
    membershipId: input.landlordMembershipId,
  };
  const caretakerCtx = {
    orgId: input.orgId,
    userId: input.caretakerUserId,
    role: 'caretaker' as const,
    membershipId: input.caretakerMembershipId,
  };
  const tenantCtx = (t: { userId: string; membershipId: string }) => ({
    orgId: input.orgId,
    userId: t.userId,
    role: 'tenant' as const,
    membershipId: t.membershipId,
  });

  const t1 = input.villaLeases[0]!;
  const t2 = input.villaLeases[1]!;
  const t3 = input.villaLeases[2]!;
  const t4 = input.villaLeases[3]!;
  const t7 = input.towerLeases[1]!;

  // A request is created (with its whole status history) only when no request with that title exists on the lease.
  const once = async (leaseId: string, title: string, create: () => Promise<void>): Promise<void> => {
    const found = await db.$tx(
      { orgId: input.orgId, userId: input.landlordUserId, role: 'landlord', isAdmin: false },
      (tx) =>
        tx.maintenanceRequest.findFirst({
          where: { orgId: input.orgId, leaseId, title },
          select: { id: true },
        }),
    );
    if (!found) await create();
  };

  // 1. open (Rahman Tower 2A)
  await once(t7.leaseId, 'Lift 2nd floor call button stuck', async () => {
    await maintenance.createRequest(tenantCtx(t7), {
      leaseId: t7.leaseId,
      category: 'lift',
      priority: 'normal',
      title: 'Lift 2nd floor call button stuck',
      description: 'The down button on the 2nd floor landing stays pressed in after pushing.',
      photoFileIds: [],
    });
  });

  // 2. assigned (Rahman Villa 1A)
  await once(t1.leaseId, 'Kitchen sink pipe leaking', async () => {
    const r2 = await maintenance.createRequest(tenantCtx(t1), {
      leaseId: t1.leaseId,
      category: 'plumbing',
      priority: 'urgent',
      title: 'Kitchen sink pipe leaking',
      description: 'Water is dripping continuously under the kitchen sink cabinet.',
      photoFileIds: [],
    });
    await maintenance.assignRequest(landlordCtx, r2.id, { membershipId: input.caretakerMembershipId });
    await maintenance.addComment(caretakerCtx, r2.id, {
      body: 'Will inspect with a plumber tomorrow morning.',
    });
  });

  // 3. in_progress (Rahman Villa 1B)
  await once(t2.leaseId, 'Bedroom ceiling fan regulator sparking', async () => {
    const r3 = await maintenance.createRequest(tenantCtx(t2), {
      leaseId: t2.leaseId,
      category: 'electrical',
      priority: 'urgent',
      title: 'Bedroom ceiling fan regulator sparking',
      description: 'The fan speed regulator sparks slightly when turned past level 2.',
      photoFileIds: [],
    });
    await maintenance.assignRequest(landlordCtx, r3.id, { membershipId: input.caretakerMembershipId });
    await maintenance.changeStatus(caretakerCtx, r3.id, {
      to: 'in_progress',
      note: 'Replacing faulty switchboard regulator.',
    });
  });

  // 4. resolved (Rahman Villa 2A)
  await once(t3.leaseId, 'Low gas stove pressure in evening', async () => {
    const r4 = await maintenance.createRequest(tenantCtx(t3), {
      leaseId: t3.leaseId,
      category: 'gas',
      priority: 'normal',
      title: 'Low gas stove pressure in evening',
      description: 'Burner flame drops very low between 7 PM and 9 PM.',
      photoFileIds: [],
    });
    await maintenance.assignRequest(landlordCtx, r4.id, { membershipId: input.caretakerMembershipId });
    await maintenance.changeStatus(caretakerCtx, r4.id, { to: 'in_progress' });
    await maintenance.changeStatus(caretakerCtx, r4.id, {
      to: 'resolved',
      note: 'Cleared regulator valve and tested for leaks.',
    });
  });

  // 5. closed (Rahman Villa 2B)
  await once(t4.leaseId, 'Stairwell drain blocked near 2B', async () => {
    const r5 = await maintenance.createRequest(tenantCtx(t4), {
      leaseId: t4.leaseId,
      category: 'cleaning',
      priority: 'low',
      title: 'Stairwell drain blocked near 2B',
      description: 'Rainwater collects on the 2nd floor landing near the stairwell.',
      photoFileIds: [],
    });
    await maintenance.assignRequest(landlordCtx, r5.id, { membershipId: input.caretakerMembershipId });
    await maintenance.changeStatus(caretakerCtx, r5.id, { to: 'in_progress' });
    await maintenance.changeStatus(caretakerCtx, r5.id, {
      to: 'resolved',
      note: 'Cleared drain blockage.',
    });
    await maintenance.changeStatus(tenantCtx(t4), r5.id, {
      to: 'closed',
      note: 'Drain is clear now, thank you.',
    });
  });
}

export interface BillingPaymentSeedInput {
  orgId: string;
  landlordUserId: string;
  landlordMembershipId: string;
  villaId: string;
  towerId: string;
  months: [string, string, string];
  villaLeases: Array<{ leaseId: string; unitId: string; userId: string; membershipId: string }>;
  towerLeases: Array<{ leaseId: string; unitId: string; userId: string; membershipId: string }>;
}

// Monthly kWh consumption per Rahman Villa submeter unit (rate = 900 poisha / kWh = ৳9.00/kWh).
const VILLA_KWH_PER_MONTH = [120, 100, 150, 110, 160] as const;
export const VILLA_MOVE_IN_READINGS = [1000, 2000, 3000, 4000, 5000] as const;

/**
 * Seeds 3 consecutive months of meter readings, generated/issued bills (via BillingService / @bm/domain),
 * confirmed manual payments across all methods (`cash`, `bkash`, `nagad`, `bank`), and one `pending_claim`
 * payment through PaymentsService.
 */
export async function seedBillingAndPayments(db: Db, input: BillingPaymentSeedInput): Promise<void> {
  const billing = new BillingService(db);
  const payments = new PaymentsService(db);

  const landlordBillingCtx = {
    orgId: input.orgId,
    userId: input.landlordUserId,
    role: 'landlord' as const,
    membershipId: input.landlordMembershipId,
  };
  const landlordPaymentCtx = {
    orgId: input.orgId,
    userId: input.landlordUserId,
    role: 'landlord',
    membershipId: input.landlordMembershipId,
  };

  const [m0, m1, m2] = input.months;
  const v = input.villaLeases;
  const t = input.towerLeases;

  // Monthly bill totals with full-month proration (see seed.ts header comment for derivation):
  //   Villa 1A..3A: 1_576_000, 1_558_000, 1_803_000, 1_767_000, 1_912_000
  //   Tower G-Shop..3A: 2_150_000, 2_010_000, 1_210_000
  const runningReadings: number[] = [...VILLA_MOVE_IN_READINGS];
  const landlordTenantCtx = {
    orgId: input.orgId,
    userId: input.landlordUserId,
    role: 'landlord' as const,
    isAdmin: false,
  };

  // Idempotence: a reading is entered only if the unit has none for the month (an existing one also becomes the
  // base of the next month), and every payment carries a unique SEED- reference and is recorded only if no
  // payment with that reference exists.
  const recordOnce = async (p: Parameters<typeof payments.recordPayment>[1]): Promise<void> => {
    const found = await db.$tx(landlordTenantCtx, (tx) =>
      tx.payment.findFirst({ where: { orgId: input.orgId, reference: p.reference }, select: { id: true } }),
    );
    if (!found) await payments.recordPayment(landlordPaymentCtx, p);
  };

  const generateAndIssueMonth = async (month: string): Promise<void> => {
    for (const [idx, lease] of v.entries()) {
      const existing = await db.$tx(landlordTenantCtx, (tx) =>
        tx.meterReading.findUnique({
          where: {
            orgId_unitId_periodMonth: {
              orgId: input.orgId,
              unitId: lease.unitId,
              periodMonth: new Date(`${month}-01T00:00:00.000Z`),
            },
          },
          select: { reading: true },
        }),
      );
      if (existing) {
        runningReadings[idx] = existing.reading;
        continue;
      }
      // A bill already exists for this lease and month (an earlier run got that far) but its reading is missing:
      // the bill is issued and frozen, so the service would refuse a new reading.
      const billed = await db.$tx(landlordTenantCtx, (tx) =>
        tx.bill.findFirst({
          where: {
            orgId: input.orgId,
            leaseId: lease.leaseId,
            periodMonth: new Date(`${month}-01T00:00:00.000Z`),
          },
          select: { id: true },
        }),
      );
      if (billed) {
        const frozen = runningReadings[idx]! + VILLA_KWH_PER_MONTH[idx]!;
        runningReadings[idx] = frozen;
        // The missing reading row is recorded as it was (no billing side effects) so the next month's
        // "previous reading" is right.
        await db.$tx(landlordTenantCtx, (tx) =>
          tx.meterReading.create({
            data: {
              orgId: input.orgId,
              unitId: lease.unitId,
              periodMonth: new Date(`${month}-01T00:00:00.000Z`),
              reading: frozen,
              enteredBy: input.landlordUserId,
            },
          }),
        );
        continue;
      }
      const nextReading = runningReadings[idx]! + VILLA_KWH_PER_MONTH[idx]!;
      runningReadings[idx] = nextReading;
      await billing.enterReading(landlordBillingCtx, {
        unitId: lease.unitId,
        month,
        reading: nextReading,
      });
    }
    await billing.runGeneration(landlordBillingCtx, { buildingId: input.villaId, month });
    await billing.runGeneration(landlordBillingCtx, { buildingId: input.towerId, month });
    await billing.issueReadyBills(landlordBillingCtx, { buildingId: input.villaId, month });
    await billing.issueReadyBills(landlordBillingCtx, { buildingId: input.towerId, month });
  };

  // Month m0 (2 months ago): all 8 leases billed and paid in full across cash, bkash, nagad, bank
  await generateAndIssueMonth(m0);
  const m0PaidOn = `${m0}-08`;
  await recordOnce({
    leaseId: v[0]!.leaseId,
    amountPoisha: 1_576_000,
    method: 'bkash',
    reference: 'SEED-M0-V1A',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: v[1]!.leaseId,
    amountPoisha: 1_558_000,
    reference: 'SEED-M0-V1',
    method: 'cash',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: v[2]!.leaseId,
    amountPoisha: 1_803_000,
    method: 'nagad',
    reference: 'SEED-M0-V2A',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: v[3]!.leaseId,
    amountPoisha: 1_767_000,
    method: 'bank',
    reference: 'SEED-M0-V2B',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: v[4]!.leaseId,
    amountPoisha: 1_912_000,
    method: 'bkash',
    reference: 'SEED-M0-V3A',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: t[0]!.leaseId,
    amountPoisha: 2_150_000,
    method: 'bank',
    reference: 'SEED-M0-TGS',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: t[1]!.leaseId,
    amountPoisha: 2_010_000,
    reference: 'SEED-M0-T1',
    method: 'cash',
    paidOn: m0PaidOn,
  });
  await recordOnce({
    leaseId: t[2]!.leaseId,
    amountPoisha: 1_210_000,
    method: 'nagad',
    reference: 'SEED-M0-T3A',
    paidOn: m0PaidOn,
  });

  // Month m1 (previous month): 6 leases paid in full; Villa 1B & Tower 2A partly paid (guaranteed overdue)
  await generateAndIssueMonth(m1);
  const m1PaidOn = `${m1}-08`;
  await recordOnce({
    leaseId: v[0]!.leaseId,
    amountPoisha: 1_576_000,
    method: 'bkash',
    reference: 'SEED-M1-V1A',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: v[1]!.leaseId,
    amountPoisha: 800_000, // partial: leaves 758_000 overdue from m1
    reference: 'SEED-M1-V1',
    method: 'cash',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: v[2]!.leaseId,
    amountPoisha: 1_803_000,
    reference: 'SEED-M1-V2',
    method: 'cash',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: v[3]!.leaseId,
    amountPoisha: 1_767_000,
    method: 'bank',
    reference: 'SEED-M1-V2B',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: v[4]!.leaseId,
    amountPoisha: 1_912_000,
    method: 'nagad',
    reference: 'SEED-M1-V3A',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: t[0]!.leaseId,
    amountPoisha: 2_150_000,
    method: 'bank',
    reference: 'SEED-M1-TGS',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: t[1]!.leaseId,
    amountPoisha: 1_000_000, // partial: leaves 1_010_000 overdue from m1
    method: 'bkash',
    reference: 'SEED-M1-T2A',
    paidOn: m1PaidOn,
  });
  await recordOnce({
    leaseId: t[2]!.leaseId,
    amountPoisha: 1_210_000,
    reference: 'SEED-M1-T2',
    method: 'cash',
    paidOn: m1PaidOn,
  });

  // Month m2 (current seed month): all 8 issued; Villa 1A paid in full, Tower G-Shop partly paid, others unpaid
  await generateAndIssueMonth(m2);
  const m2PaidOn = `${m2}-01`;
  await recordOnce({
    leaseId: v[0]!.leaseId,
    amountPoisha: 1_576_000,
    method: 'bank',
    reference: 'SEED-M2-V1A',
    paidOn: m2PaidOn,
  });
  await recordOnce({
    leaseId: t[0]!.leaseId,
    amountPoisha: 1_000_000, // partial on current month: leaves 1_150_000 due
    reference: 'SEED-M2-T0',
    method: 'cash',
    paidOn: m2PaidOn,
  });

  // One pending_claim submitted by Villa 2A tenant for staff confirmation
  const claimExists = await db.$tx(landlordTenantCtx, (tx) =>
    tx.payment.findFirst({
      where: { orgId: input.orgId, reference: 'SEED-CLAIM-M2-V2A' },
      select: { id: true },
    }),
  );
  if (!claimExists)
    await payments.submitClaim(
      {
        orgId: input.orgId,
        userId: v[2]!.userId,
        role: 'tenant',
        membershipId: v[2]!.membershipId,
      },
      {
        leaseId: v[2]!.leaseId,
        amountPoisha: 1_803_000,
        method: 'bkash',
        reference: 'SEED-CLAIM-M2-V2A',
        paidOn: m2PaidOn,
      },
    );
}
