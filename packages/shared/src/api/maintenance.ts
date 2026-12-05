import { z } from 'zod';
import {
  maintenanceCategorySchema,
  maintenanceEventKindSchema,
  maintenancePrioritySchema,
  maintenanceStatusSchema,
  type MaintenanceCategory,
  type MaintenanceEventKind,
  type MaintenancePriority,
  type MaintenanceStatus,
} from '../enums';
import { uuidListSchema } from '../ids';
import { cursorQuerySchema, dataEnvelope, listEnvelope, uuidSchema } from './common';

export type { MaintenanceCategory, MaintenanceEventKind, MaintenancePriority, MaintenanceStatus };

const booleanQuerySchema = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((value) => value === 'true'),
]);

export const createMaintenanceRequestSchema = z
  .object({
    leaseId: uuidSchema,
    category: maintenanceCategorySchema,
    priority: maintenancePrioritySchema.default('normal'),
    title: z
      .string()
      .trim()
      .min(3, 'Title must be at least 3 characters')
      .max(120, 'Title must be at most 120 characters'),
    description: z
      .string()
      .trim()
      .min(1, 'Description is required')
      .max(2000, 'Description must be at most 2000 characters'),
    photoFileIds: uuidListSchema(3).default([]),
  })
  .meta({ id: 'CreateMaintenanceRequest' });
export type CreateMaintenanceRequestInput = z.infer<typeof createMaintenanceRequestSchema>;

export const listMaintenanceQuerySchema = cursorQuerySchema.extend({
  status: maintenanceStatusSchema.optional(),
  buildingId: uuidSchema.optional(),
  priority: maintenancePrioritySchema.optional(),
  assignedToMe: booleanQuerySchema.optional(),
  active: booleanQuerySchema.optional(),
});
export type ListMaintenanceQuery = z.infer<typeof listMaintenanceQuerySchema>;

export const assignMaintenanceSchema = z
  .object({
    membershipId: uuidSchema,
  })
  .meta({ id: 'AssignMaintenanceRequest' });
export type AssignMaintenanceInput = z.infer<typeof assignMaintenanceSchema>;

/** `assigned` is reached only via `/assign`, so status transitions never accept it. */
export const maintenanceTargetStatusSchema = z.enum(['in_progress', 'resolved', 'closed', 'open']);
export type MaintenanceTargetStatus = z.infer<typeof maintenanceTargetStatusSchema>;

export const maintenanceStatusChangeSchema = z
  .object({
    to: maintenanceTargetStatusSchema,
    note: z.string().trim().max(1000, 'Note must be at most 1000 characters').optional(),
  })
  .meta({ id: 'MaintenanceStatusChange' });
export type MaintenanceStatusChangeInput = z.infer<typeof maintenanceStatusChangeSchema>;

export const maintenanceCommentSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(1, 'Comment is required')
      .max(2000, 'Comment must be at most 2000 characters'),
    fileId: uuidSchema.optional(),
  })
  .meta({ id: 'MaintenanceCommentRequest' });
export type MaintenanceCommentInput = z.infer<typeof maintenanceCommentSchema>;

export const maintenanceActorSchema = z
  .object({
    id: uuidSchema,
    fullName: z.string(),
  })
  .meta({ id: 'MaintenanceActor' });
export type MaintenanceActor = z.infer<typeof maintenanceActorSchema>;

export const maintenanceActionSchema = z.enum(['assign', 'start', 'resolve', 'close', 'reopen', 'comment']);
export type MaintenanceAction = z.infer<typeof maintenanceActionSchema>;

export const maintenanceRequestResponseSchema = z
  .object({
    id: uuidSchema,
    buildingId: uuidSchema,
    buildingName: z.string(),
    unitId: uuidSchema,
    unitLabel: z.string(),
    leaseId: uuidSchema,
    createdBy: maintenanceActorSchema,
    category: maintenanceCategorySchema,
    priority: maintenancePrioritySchema,
    title: z.string(),
    description: z.string(),
    status: maintenanceStatusSchema,
    assignee: z
      .object({
        membershipId: uuidSchema,
        fullName: z.string(),
      })
      .nullable(),
    resolvedAt: z.string().nullable(),
    closedAt: z.string().nullable(),
    reopenCount: z.number().int().nonnegative(),
    createdAt: z.string(),
    updatedAt: z.string(),
    photoFileIds: z.array(uuidSchema),
    canReopenUntil: z.string().nullable(),
  })
  .meta({ id: 'MaintenanceRequest' });
export type MaintenanceRequestResponse = z.infer<typeof maintenanceRequestResponseSchema>;

export const maintenanceEventResponseSchema = z
  .object({
    id: uuidSchema,
    kind: maintenanceEventKindSchema,
    actor: maintenanceActorSchema,
    fromStatus: maintenanceStatusSchema.nullable(),
    toStatus: maintenanceStatusSchema.nullable(),
    body: z.string().nullable(),
    fileId: uuidSchema.nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'MaintenanceEvent' });
export type MaintenanceEventResponse = z.infer<typeof maintenanceEventResponseSchema>;

export const maintenanceDetailResponseSchema = maintenanceRequestResponseSchema
  .extend({
    events: z.array(maintenanceEventResponseSchema),
    allowedActions: z.array(maintenanceActionSchema),
  })
  .meta({ id: 'MaintenanceDetail' });
export type MaintenanceDetailResponse = z.infer<typeof maintenanceDetailResponseSchema>;

export const maintenanceListResponseSchema = z
  .object({
    items: z.array(maintenanceRequestResponseSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'MaintenanceList' });
export type MaintenanceListResponse = z.infer<typeof maintenanceListResponseSchema>;

export const maintenanceRequestEnvelopeSchema = dataEnvelope(maintenanceRequestResponseSchema).meta({
  id: 'MaintenanceRequestResponse',
});
export type MaintenanceRequestEnvelope = z.infer<typeof maintenanceRequestEnvelopeSchema>;

export const maintenanceDetailEnvelopeSchema = dataEnvelope(maintenanceDetailResponseSchema).meta({
  id: 'MaintenanceDetailResponse',
});
export type MaintenanceDetailEnvelope = z.infer<typeof maintenanceDetailEnvelopeSchema>;

export const maintenanceEventEnvelopeSchema = dataEnvelope(maintenanceEventResponseSchema).meta({
  id: 'MaintenanceEventResponse',
});
export type MaintenanceEventEnvelope = z.infer<typeof maintenanceEventEnvelopeSchema>;

export const maintenanceRequestsListEnvelopeSchema = listEnvelope(maintenanceRequestResponseSchema).meta({
  id: 'MaintenanceListResponse',
});
export type MaintenanceRequestsListEnvelope = z.infer<typeof maintenanceRequestsListEnvelopeSchema>;
