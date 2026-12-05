import { z } from 'zod';
import { maintenancePrioritySchema, maintenanceStatusSchema } from '../enums';
import { dataEnvelope, uuidSchema } from './common';

export const yearMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be in YYYY-MM format');
export type YearMonth = z.infer<typeof yearMonthSchema>;

export const landlordDashboardQuerySchema = z.object({
  month: yearMonthSchema.optional(),
});
export type LandlordDashboardQuery = z.infer<typeof landlordDashboardQuerySchema>;

export const dashboardOccupancySchema = z
  .object({
    occupiedUnits: z.number().int().nonnegative(),
    totalUnits: z.number().int().nonnegative(),
  })
  .meta({ id: 'DashboardOccupancy' });
export type DashboardOccupancy = z.infer<typeof dashboardOccupancySchema>;

export const dashboardOpenRequestsSummarySchema = z
  .object({
    urgent: z.number().int().nonnegative(),
    normal: z.number().int().nonnegative(),
    low: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .meta({ id: 'DashboardOpenRequestsSummary' });
export type DashboardOpenRequestsSummary = z.infer<typeof dashboardOpenRequestsSummarySchema>;

export const dashboardMonthlyHistoryItemSchema = z
  .object({
    month: yearMonthSchema,
    billedPoisha: z.number().int().nonnegative(),
    collectedPoisha: z.number().int().nonnegative(),
  })
  .meta({ id: 'DashboardMonthlyHistoryItem' });
export type DashboardMonthlyHistoryItem = z.infer<typeof dashboardMonthlyHistoryItemSchema>;

export const landlordDashboardDtoSchema = z
  .object({
    month: yearMonthSchema,
    billedPoisha: z.number().int().nonnegative(),
    collectedPoisha: z.number().int().nonnegative(),
    outstandingPoisha: z.number().int().nonnegative(),
    overdueCount: z.number().int().nonnegative(),
    occupancy: dashboardOccupancySchema,
    openRequests: dashboardOpenRequestsSummarySchema,
    history: z.array(dashboardMonthlyHistoryItemSchema),
  })
  .meta({ id: 'LandlordDashboard' });
export type LandlordDashboardDto = z.infer<typeof landlordDashboardDtoSchema>;

export const landlordDashboardResponseSchema = dataEnvelope(landlordDashboardDtoSchema).meta({
  id: 'LandlordDashboardResponse',
});

export const caretakerRequestSummarySchema = z
  .object({
    id: uuidSchema,
    title: z.string(),
    status: maintenanceStatusSchema,
    priority: maintenancePrioritySchema,
    buildingId: uuidSchema,
  })
  .meta({ id: 'CaretakerRequestSummary' });
export type CaretakerRequestSummary = z.infer<typeof caretakerRequestSummarySchema>;

export const caretakerDashboardDtoSchema = z
  .object({
    readingsMissing: z.number().int().nonnegative(),
    pendingClaims: z.number().int().nonnegative(),
    myRequests: z.array(caretakerRequestSummarySchema),
  })
  .meta({ id: 'CaretakerDashboard' });
export type CaretakerDashboardDto = z.infer<typeof caretakerDashboardDtoSchema>;

export const caretakerDashboardResponseSchema = dataEnvelope(caretakerDashboardDtoSchema).meta({
  id: 'CaretakerDashboardResponse',
});

export const tenantDuesSummarySchema = z
  .object({
    totalPoisha: z.number().int().nonnegative(),
    billCount: z.number().int().nonnegative(),
    nextDueDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    overdue: z.boolean(),
  })
  .meta({ id: 'TenantDuesSummary' });
export type TenantDuesSummary = z.infer<typeof tenantDuesSummarySchema>;

export const tenantLatestNoticeSchema = z
  .object({
    id: uuidSchema,
    title: z.string(),
    buildingId: uuidSchema,
    createdAt: z.string(),
  })
  .meta({ id: 'TenantLatestNotice' });
export type TenantLatestNotice = z.infer<typeof tenantLatestNoticeSchema>;

export const tenantOpenRequestSummarySchema = z
  .object({
    id: uuidSchema,
    title: z.string(),
    status: maintenanceStatusSchema,
    priority: maintenancePrioritySchema,
  })
  .meta({ id: 'TenantOpenRequestSummary' });
export type TenantOpenRequestSummary = z.infer<typeof tenantOpenRequestSummarySchema>;

export const tenantDashboardDtoSchema = z
  .object({
    dues: tenantDuesSummarySchema,
    latestNotice: tenantLatestNoticeSchema.nullable(),
    openRequests: z.array(tenantOpenRequestSummarySchema),
  })
  .meta({ id: 'TenantDashboard' });
export type TenantDashboardDto = z.infer<typeof tenantDashboardDtoSchema>;

export const tenantDashboardResponseSchema = dataEnvelope(tenantDashboardDtoSchema).meta({
  id: 'TenantDashboardResponse',
});
