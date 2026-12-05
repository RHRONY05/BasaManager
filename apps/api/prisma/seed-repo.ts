import type { Tx } from '../src/config/db';
import type { Db } from '../src/config/db';
import type { ElectricityMode, LateFeeType, MembershipRole, UnitType } from '../src/generated/prisma/client';
import { hashPassword } from '../src/lib/passwords';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service';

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

export async function createOrg(
  tx: Tx,
  o: { id: string; name: string; slug: string; isDemo: boolean; createdBy: string },
): Promise<void> {
  await tx.organization.create({ data: o });
}

export async function addMember(
  tx: Tx,
  orgId: string,
  userId: string,
  role: MembershipRole,
): Promise<string> {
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

export async function createBuilding(tx: Tx, orgId: string, b: BuildingInput): Promise<string> {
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

export async function createUnit(tx: Tx, orgId: string, buildingId: string, u: UnitInput): Promise<string> {
  const row = await tx.unit.create({
    data: {
      orgId,
      buildingId,
      label: u.label,
      floor: u.floor,
      type: u.type,
      defaultRentPoisha: u.rentPoisha,
      electricityMode: u.electricityMode,
      charges: { create: u.charges.map((c) => ({ orgId, name: c.name, amountPoisha: c.amountPoisha })) },
    },
    select: { id: true },
  });
  return row.id;
}

export async function assignCaretaker(
  tx: Tx,
  orgId: string,
  membershipId: string,
  buildingId: string,
): Promise<void> {
  await tx.caretakerBuilding.create({ data: { orgId, membershipId, buildingId } });
}

export type LeaseSeedInput = {
  unitId: string;
  tenantMembershipId: string;
  startDate: Date;
  monthlyRentPoisha: bigint;
  depositPoisha: bigint;
  householdSize: number;
  status: 'active';
  createdBy: string;
  charges: { name: string; amountPoisha: bigint }[];
};

export async function createLease(tx: Tx, orgId: string, l: LeaseSeedInput): Promise<string> {
  const lease = await tx.lease.create({
    data: {
      orgId,
      unitId: l.unitId,
      startDate: l.startDate,
      monthlyRentPoisha: l.monthlyRentPoisha,
      depositPoisha: l.depositPoisha,
      householdSize: l.householdSize,
      status: l.status,
      createdBy: l.createdBy,
      charges: {
        create: l.charges.map((c) => ({
          name: c.name,
          amountPoisha: c.amountPoisha,
        })),
      },
    },
    select: { id: true },
  });

  await tx.leaseTenant.create({
    data: {
      orgId,
      leaseId: lease.id,
      membershipId: l.tenantMembershipId,
      isPrimary: true,
    },
  });

  return lease.id;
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

  // 1. open (Rahman Tower 2A)
  await maintenance.createRequest(tenantCtx(t7), {
    leaseId: t7.leaseId,
    category: 'lift',
    priority: 'normal',
    title: 'Lift 2nd floor call button stuck',
    description: 'The down button on the 2nd floor landing stays pressed in after pushing.',
    photoFileIds: [],
  });

  // 2. assigned (Rahman Villa 1A)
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

  // 3. in_progress (Rahman Villa 1B)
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

  // 4. resolved (Rahman Villa 2A)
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

  // 5. closed (Rahman Villa 2B)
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
}
