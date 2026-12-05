import { z } from 'zod';
import { orgStatusSchema } from '../enums';
import { cursorQuerySchema, dataEnvelope, listEnvelope, uuidSchema } from './common';

export const adminOrgsQuerySchema = cursorQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
});
export type AdminOrgsQuery = z.infer<typeof adminOrgsQuerySchema>;

export const adminOrgDtoSchema = z
  .object({
    id: uuidSchema,
    name: z.string(),
    slug: z.string(),
    status: orgStatusSchema,
    isDemo: z.boolean(),
    createdAt: z.string(),
    buildingCount: z.number().int().nonnegative(),
    unitCount: z.number().int().nonnegative(),
    activeLeaseCount: z.number().int().nonnegative(),
    memberCount: z.number().int().nonnegative(),
  })
  .meta({ id: 'AdminOrg' });
export type AdminOrgDto = z.infer<typeof adminOrgDtoSchema>;

export const adminOrgsResponseSchema = listEnvelope(adminOrgDtoSchema).meta({
  id: 'AdminOrgsResponse',
});

export const suspendOrgRequestSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Reason must be at least 3 characters')
      .max(500, 'Reason must be at most 500 characters'),
  })
  .meta({ id: 'SuspendOrgRequest' });
export type SuspendOrgRequest = z.infer<typeof suspendOrgRequestSchema>;

export const reactivateOrgRequestSchema = z
  .object({
    reason: z.string().trim().max(500, 'Reason must be at most 500 characters').optional(),
  })
  .default({})
  .meta({ id: 'ReactivateOrgRequest' });
export type ReactivateOrgRequest = z.infer<typeof reactivateOrgRequestSchema>;

export const adminOrgStatusDtoSchema = z
  .object({
    id: uuidSchema,
    status: orgStatusSchema,
  })
  .meta({ id: 'AdminOrgStatus' });
export type AdminOrgStatusDto = z.infer<typeof adminOrgStatusDtoSchema>;

export const adminOrgStatusResponseSchema = dataEnvelope(adminOrgStatusDtoSchema).meta({
  id: 'AdminOrgStatusResponse',
});

export const healthItemDtoSchema = z
  .object({
    id: uuidSchema,
    orgId: uuidSchema.nullable(),
    name: z.string(),
    status: z.string(),
    attempts: z.number().int().nullable(),
    at: z.string(),
    finishedAt: z.string().nullable(),
  })
  .meta({ id: 'HealthItem' });
export type HealthItemDto = z.infer<typeof healthItemDtoSchema>;

export const adminHealthCountsDtoSchema = z
  .object({
    orgs: z.number().int().nonnegative(),
    suspendedOrgs: z.number().int().nonnegative(),
    outboxPending: z.number().int().nonnegative(),
    outboxFailed: z.number().int().nonnegative(),
  })
  .meta({ id: 'AdminHealthCounts' });
export type AdminHealthCountsDto = z.infer<typeof adminHealthCountsDtoSchema>;

export const adminHealthDtoSchema = z
  .object({
    jobRuns: z.array(healthItemDtoSchema),
    failedOutbox: z.array(healthItemDtoSchema),
    flaggedIntents: z.array(healthItemDtoSchema),
    stuckIntents: z.array(healthItemDtoSchema),
    counts: adminHealthCountsDtoSchema,
  })
  .meta({ id: 'AdminHealth' });
export type AdminHealthDto = z.infer<typeof adminHealthDtoSchema>;

export const adminHealthResponseSchema = dataEnvelope(adminHealthDtoSchema).meta({
  id: 'AdminHealthResponse',
});
