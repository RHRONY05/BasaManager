import { z } from 'zod';
import { leaseStatusSchema, depositEntryKindSchema } from '../enums';
import { uuidSchema } from './common';

export const getActiveLeaseQuerySchema = z.object({
  unitId: uuidSchema.optional(),
});
export type GetActiveLeaseQuery = z.infer<typeof getActiveLeaseQuerySchema>;

export const leaseChargeInputSchema = z.object({
  name: z.string().trim().min(1, 'Charge name is required').max(100),
  amountPoisha: z.number().int().nonnegative('Amount must be non-negative integer'),
});
export type LeaseChargeInput = z.infer<typeof leaseChargeInputSchema>;

export const createLeaseSchema = z.object({
  unitId: z.string().uuid(),
  tenantEmail: z
    .string()
    .email()
    .transform((e) => e.toLowerCase().trim()),
  tenantName: z.string().trim().min(1, 'Tenant name is required').max(100),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be YYYY-MM-DD')
    .refine((val) => {
      const parts = val.split('-').map(Number);
      const year = parts[0]!;
      const month = parts[1]!;
      const day = parts[2]!;
      const d = new Date(year, month - 1, day);
      return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
    }, 'Start date must be a valid calendar date'),
  monthlyRentPoisha: z.number().int().nonnegative('Rent must be non-negative integer'),
  depositPoisha: z.number().int().nonnegative('Deposit must be non-negative integer').default(0),
  householdSize: z.number().int().min(1, 'Household size must be at least 1').max(20).default(1),
  charges: z.array(leaseChargeInputSchema).optional().default([]),
  moveInReading: z.number().int().min(0).optional(),
});
export type CreateLeaseInput = z.infer<typeof createLeaseSchema>;

export const listLeasesQuerySchema = z.object({
  status: leaseStatusSchema.optional(),
  buildingId: z.string().uuid().optional(),
});
export type ListLeasesQuery = z.infer<typeof listLeasesQuerySchema>;

export const recordDepositSchema = z.object({
  kind: depositEntryKindSchema,
  amountPoisha: z.number().int().positive('Amount must be a positive integer'),
  note: z.string().trim().max(500).optional(),
});
export type RecordDepositInput = z.infer<typeof recordDepositSchema>;

export const leaseUnitResponseSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  floor: z.number().int().nullable(),
  type: z.string(),
  buildingId: z.string().uuid(),
  buildingName: z.string(),
});

export const leaseChargeResponseSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  amountPoisha: z.number().int(),
});

export const leaseTenantResponseSchema = z.object({
  membershipId: z.string().uuid(),
  userId: z.string().uuid(),
  fullName: z.string(),
  email: z.string(),
  isPrimary: z.boolean(),
  joinedAt: z.string(),
});

export const leaseResponseSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  unitId: z.string().uuid(),
  unit: leaseUnitResponseSchema.optional(),
  status: leaseStatusSchema,
  startDate: z.string(),
  endDate: z.string().nullable(),
  noticeDate: z.string().nullable(),
  settlementFileId: z.string().uuid().nullable(),
  monthlyRentPoisha: z.number().int(),
  depositPoisha: z.number().int(),
  depositHeldPoisha: z.number().int(),
  householdSize: z.number().int(),
  moveInReading: z.number().int().nullable(),
  charges: z.array(leaseChargeResponseSchema),
  tenants: z.array(leaseTenantResponseSchema),
  creditPoisha: z.number().int(),
  duesPoisha: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const leasesListResponseSchema = z.object({
  data: z.array(leaseResponseSchema),
});

export const singleLeaseResponseSchema = z.object({
  data: leaseResponseSchema,
});

export const depositEntryResponseSchema = z.object({
  data: z.object({
    id: z.string().uuid(),
    kind: depositEntryKindSchema,
    amountPoisha: z.number().int(),
    note: z.string().nullable(),
    createdAt: z.date().or(z.string()),
  }),
});

export interface LeaseChargeDto {
  id: string;
  name: string;
  amountPoisha: number;
}

export interface LeaseTenantDto {
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  isPrimary: boolean;
  joinedAt: string;
}

export interface LeaseUnitDto {
  id: string;
  label: string;
  floor: number;
  type: string;
  buildingId: string;
  buildingName: string;
}

export interface LeaseDto {
  id: string;
  orgId: string;
  unitId: string;
  unit: LeaseUnitDto;
  status: z.infer<typeof leaseStatusSchema>;
  startDate: string;
  endDate: string | null;
  noticeDate: string | null;
  settlementFileId: string | null;
  monthlyRentPoisha: number;
  depositPoisha: number;
  depositHeldPoisha: number;
  householdSize: number;
  moveInReading: number | null;
  charges: LeaseChargeDto[];
  tenants: LeaseTenantDto[];
  creditPoisha: number;
  duesPoisha: number;
  createdAt: string;
  updatedAt: string;
}

export interface TenantHistoryDto {
  tenant: {
    membershipId: string;
    userId: string;
    fullName: string;
    email: string;
    status: string;
    createdAt: string;
  };
  leases: LeaseDto[];
  bills: Array<{
    id: string;
    leaseId: string;
    periodMonth: string;
    totalPoisha: number;
    status: string;
    dueDate: string;
  }>;
  payments: Array<{
    id: string;
    leaseId: string;
    amountPoisha: number;
    method: string;
    status: string;
    receiptNumber?: string | null;
    createdAt: string;
  }>;
}

// ── Move-out (V15): notice, settlement preview, end lease ─────────────────────────────────────────

const moveOutCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .refine((val) => {
    const [year, month, day] = val.split('-').map(Number) as [number, number, number];
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  }, 'Date must be a valid calendar date');

export const giveNoticeSchema = z
  .object({ moveOutDate: moveOutCalendarDateSchema })
  .meta({ id: 'GiveNoticeRequest' });
export type GiveNoticeInput = z.infer<typeof giveNoticeSchema>;

export const settlementPreviewQuerySchema = z.object({
  moveOutDate: moveOutCalendarDateSchema,
  moveOutReading: z.coerce.number().int().min(0).optional(),
});
export type SettlementPreviewQuery = z.infer<typeof settlementPreviewQuerySchema>;

export const endLeaseSchema = z
  .object({
    moveOutDate: moveOutCalendarDateSchema,
    moveOutReading: z.number().int().min(0).optional(),
  })
  .meta({ id: 'EndLeaseRequest' });
export type EndLeaseInput = z.infer<typeof endLeaseSchema>;

export const settlementLineKindSchema = z.enum([
  'rent',
  'fixed_charge',
  'electricity',
  'adjustment',
  'discount',
  'late_fee',
]);
export type SettlementLineKind = z.infer<typeof settlementLineKindSchema>;

export const settlementLineSchema = z.object({
  kind: settlementLineKindSchema,
  label: z.string(),
  amountPoisha: z.number().int(),
});

export const settlementSchema = z
  .object({
    moveOutDate: z.string(),
    finalBill: z
      .object({
        billId: z.string().uuid().nullable(),
        lines: z.array(settlementLineSchema),
        totalPoisha: z.number().int(),
      })
      .nullable(),
    unpaidBills: z.array(
      z.object({
        billId: z.string().uuid(),
        periodMonth: z.string(),
        balancePoisha: z.number().int(),
      }),
    ),
    totalDuesPoisha: z.number().int(),
    depositHeldPoisha: z.number().int(),
    creditPoisha: z.number().int(),
    /** max(0, min(deposit held, total dues)): the part of the deposit that pays the dues. */
    depositAppliedPoisha: z.number().int().nonnegative(),
    /** Deposit held minus the applied part: the deposit handed back. */
    depositRefundedPoisha: z.number().int().nonnegative(),
    /** Refund minus the deposit refunded: lease credit paid back to the tenant. */
    creditRefundedPoisha: z.number().int().nonnegative(),
    settlementPoisha: z.number().int(),
    refundPoisha: z.number().int(),
    amountOwedPoisha: z.number().int(),
    outcome: z.enum(['refund', 'tenant_owes', 'even']),
    leaseStatus: z.enum(['ended', 'ended_with_dues']),
    /** Things the landlord should check (e.g. a lease charge not found on an issued move-out bill). */
    warnings: z.array(z.string()),
  })
  .meta({ id: 'LeaseSettlement' });
export type LeaseSettlement = z.infer<typeof settlementSchema>;

export const settlementPreviewResponseSchema = z.object({ data: settlementSchema });

export const giveNoticeResponseSchema = z.object({
  data: z.object({
    id: z.string().uuid(),
    status: z.literal('notice'),
    noticeDate: z.string(),
    moveOutDate: z.string(),
  }),
});

export const endLeaseResponseSchema = z.object({
  data: z.object({
    leaseId: z.string().uuid(),
    status: z.enum(['ended', 'ended_with_dues']),
    endDate: z.string(),
    settlement: settlementSchema,
    settlementFileId: z.string().uuid(),
  }),
});
