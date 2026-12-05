import type { Db, MembershipRole, Prisma, Tx } from '../../config/db';
import { clock } from '../../lib/clock';
import { ApiError } from '../../lib/ApiError';
import { ErrorCode } from '@bm/shared/errors';
import { isUuid } from '@bm/shared/ids';
import { PAGE_LIMIT_DEFAULT } from '@bm/shared/api/common';
import type {
  AssignMaintenanceInput,
  CreateMaintenanceRequestInput,
  ListMaintenanceQuery,
  MaintenanceCommentInput,
  MaintenanceDetailResponse,
  MaintenanceEventResponse,
  MaintenancePriority,
  MaintenanceRequestResponse,
  MaintenanceStatusChangeInput,
} from '@bm/shared/api/maintenance';
import {
  allowedActions,
  assign as domainAssign,
  reopenDeadline,
  transition as domainTransition,
  type Actor as DomainActor,
  type MaintenanceStatus,
} from '@bm/domain';
import { emitMaintenanceUpdated } from '../../realtime/emit';

export interface MaintenanceContext {
  orgId: string;
  userId: string;
  role: MembershipRole;
  membershipId: string;
  isAdmin?: boolean;
}

const REQUEST_INCLUDE = {
  building: { select: { name: true } },
  unit: { select: { label: true } },
  creator: { select: { id: true, fullName: true } },
  assignee: {
    select: {
      id: true,
      user: { select: { fullName: true } },
    },
  },
  events: {
    where: { kind: 'photo' as const, fileId: { not: null } },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    select: { fileId: true },
  },
} satisfies Prisma.MaintenanceRequestInclude;

type RequestWithInclude = Prisma.MaintenanceRequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

const DETAIL_INCLUDE = {
  building: { select: { name: true } },
  unit: { select: { label: true } },
  creator: { select: { id: true, fullName: true } },
  assignee: {
    select: {
      id: true,
      user: { select: { fullName: true } },
    },
  },
  events: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    include: {
      actor: { select: { id: true, fullName: true } },
    },
  },
} satisfies Prisma.MaintenanceRequestInclude;

type DetailWithInclude = Prisma.MaintenanceRequestGetPayload<{ include: typeof DETAIL_INCLUDE }>;
type EventWithActor = DetailWithInclude['events'][number];

function formatRequest(
  row: Omit<RequestWithInclude, 'events'> & {
    events?: Array<{ kind?: string; fileId: string | null }>;
  },
): MaintenanceRequestResponse {
  const deadline = reopenDeadline(row.status as MaintenanceStatus, row.resolvedAt);
  const photoFileIds = (row.events ?? [])
    .filter((e) => (e.kind === undefined || e.kind === 'photo') && e.fileId !== null)
    .map((e) => e.fileId as string);

  return {
    id: row.id,
    buildingId: row.buildingId,
    buildingName: row.building.name,
    unitId: row.unitId,
    unitLabel: row.unit.label,
    leaseId: row.leaseId,
    createdBy: {
      id: row.creator.id,
      fullName: row.creator.fullName,
    },
    category: row.category,
    priority: row.priority,
    title: row.title,
    description: row.description,
    status: row.status,
    assignee: row.assignee
      ? {
          membershipId: row.assignee.id,
          fullName: row.assignee.user.fullName,
        }
      : null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    reopenCount: row.reopenCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    photoFileIds,
    canReopenUntil: deadline ? deadline.toISOString() : null,
  };
}

function formatEvent(event: EventWithActor): MaintenanceEventResponse {
  return {
    id: event.id,
    kind: event.kind,
    actor: {
      id: event.actor.id,
      fullName: event.actor.fullName,
    },
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    body: event.body,
    fileId: event.fileId,
    createdAt: event.createdAt.toISOString(),
  };
}

/**
 * List orderings (04-API.md "Maintenance", issue #38):
 *  - closed: `status=closed`, most recently closed first (closedAt desc, id desc)
 *  - newest: tenant callers, newest request first (createdAt desc, id desc)
 *  - queue:  staff working queue, urgent > normal > low, then oldest first (createdAt asc, id asc)
 * The cursor is the id of the last item; `buildCursorWhere` returns the rows strictly after it in the same order.
 */
type ListOrder = 'closed' | 'newest' | 'queue';

const ORDER_BY: Record<ListOrder, Prisma.MaintenanceRequestOrderByWithRelationInput[]> = {
  closed: [{ closedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  newest: [{ createdAt: 'desc' }, { id: 'desc' }],
  queue: [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
};

interface CursorRow {
  id: string;
  priority: MaintenancePriority;
  createdAt: Date;
  closedAt: Date | null;
}

function buildCursorWhere(order: ListOrder, cursorRow: CursorRow): Prisma.MaintenanceRequestWhereInput {
  if (order === 'closed') {
    // nulls sort last: after a dated row come older dates and every null; after a null row only nulls with a lower id
    if (cursorRow.closedAt === null) {
      return { closedAt: null, id: { lt: cursorRow.id } };
    }
    return {
      OR: [
        { closedAt: { lt: cursorRow.closedAt } },
        { closedAt: cursorRow.closedAt, id: { lt: cursorRow.id } },
        { closedAt: null },
      ],
    };
  }
  if (order === 'newest') {
    return {
      OR: [
        { createdAt: { lt: cursorRow.createdAt } },
        { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
      ],
    };
  }
  return buildQueueCursorWhere(cursorRow);
}

function buildQueueCursorWhere(cursorRow: CursorRow): Prisma.MaintenanceRequestWhereInput {
  const samePriorityAfter: Prisma.MaintenanceRequestWhereInput = {
    priority: cursorRow.priority,
    OR: [
      { createdAt: { gt: cursorRow.createdAt } },
      { createdAt: cursorRow.createdAt, id: { gt: cursorRow.id } },
    ],
  };

  if (cursorRow.priority === 'urgent') {
    return {
      OR: [samePriorityAfter, { priority: { in: ['normal', 'low'] } }],
    };
  }
  if (cursorRow.priority === 'normal') {
    return {
      OR: [samePriorityAfter, { priority: 'low' }],
    };
  }
  return samePriorityAfter;
}

export class MaintenanceService {
  constructor(private readonly prisma: Db) {}

  private toTenantCtx(ctx: MaintenanceContext) {
    return {
      orgId: ctx.orgId,
      userId: ctx.userId,
      role: ctx.role,
      isAdmin: ctx.isAdmin ?? false,
    };
  }

  private async validatePhotoFiles(
    tx: Tx,
    ctx: MaintenanceContext,
    fileIds: string[],
    fieldPath: string,
  ): Promise<void> {
    if (fileIds.length === 0) return;

    const sortedIds = [...fileIds].sort();
    // Lock candidate file rows in deterministic order so concurrent requests cannot attach the same file twice.
    for (const fileId of sortedIds) {
      await tx.$queryRaw`
        SELECT id FROM files
        WHERE org_id = ${ctx.orgId}::uuid AND id = ${fileId}::uuid
        FOR UPDATE
      `;
    }

    const files = await tx.file.findMany({
      where: {
        id: { in: fileIds },
        orgId: ctx.orgId,
        kind: 'maintenance_photo',
        uploadedBy: ctx.userId,
        deletedAt: null,
      },
      select: { id: true },
    });

    if (files.length !== fileIds.length) {
      throw ApiError.validation([
        { path: fieldPath, message: 'Invalid or inaccessible maintenance photo file' },
      ]);
    }

    const existingAttachment = await tx.maintenanceEvent.findFirst({
      where: {
        orgId: ctx.orgId,
        fileId: { in: fileIds },
      },
      select: { id: true },
    });

    if (existingAttachment) {
      throw ApiError.validation([
        { path: fieldPath, message: 'Photo file is already attached to a maintenance request' },
      ]);
    }
  }

  private async assertRequestVisible(
    tx: Tx,
    ctx: MaintenanceContext,
    req: { buildingId: string; leaseId: string },
  ): Promise<void> {
    if (ctx.role === 'landlord') {
      return;
    }

    if (ctx.role === 'caretaker') {
      const assignment = await tx.caretakerBuilding.findFirst({
        where: {
          orgId: ctx.orgId,
          membershipId: ctx.membershipId,
          buildingId: req.buildingId,
        },
        select: { buildingId: true },
      });
      if (!assignment) {
        throw ApiError.notFound('Maintenance request not found');
      }
      return;
    }

    if (ctx.role === 'tenant') {
      const leaseTenant = await tx.leaseTenant.findFirst({
        where: {
          orgId: ctx.orgId,
          membershipId: ctx.membershipId,
          leaseId: req.leaseId,
        },
        select: { leaseId: true },
      });
      if (!leaseTenant) {
        throw ApiError.notFound('Maintenance request not found');
      }
      return;
    }

    throw ApiError.notFound('Maintenance request not found');
  }

  private async lockAndFetchRequest(
    tx: Tx,
    ctx: MaintenanceContext,
    requestId: string,
  ): Promise<RequestWithInclude> {
    // Plain read + visibility check before taking a row lock so denied callers never acquire FOR UPDATE.
    const preview = await tx.maintenanceRequest.findFirst({
      where: { id: requestId, orgId: ctx.orgId },
      select: { id: true, buildingId: true, leaseId: true },
    });

    if (!preview) {
      throw ApiError.notFound('Maintenance request not found');
    }

    await this.assertRequestVisible(tx, ctx, preview);

    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM maintenance_requests
      WHERE org_id = ${ctx.orgId}::uuid AND id = ${requestId}::uuid
      FOR UPDATE
    `;

    if (locked.length === 0) {
      throw ApiError.notFound('Maintenance request not found');
    }

    const req = await tx.maintenanceRequest.findFirst({
      where: { id: requestId, orgId: ctx.orgId },
      include: REQUEST_INCLUDE,
    });

    if (!req) {
      throw ApiError.notFound('Maintenance request not found');
    }

    return req;
  }

  private async resolveOutboxRecipients(
    tx: Tx,
    orgId: string,
    leaseId: string,
    assignedTo: string | null,
    fallbackTenantUserId: string,
    target: 'tenant' | 'staff',
  ): Promise<string[]> {
    if (target === 'tenant') {
      const leaseTenants = await tx.leaseTenant.findMany({
        where: {
          orgId,
          leaseId,
          membership: { status: 'active' },
        },
        select: {
          membership: { select: { userId: true } },
        },
      });
      const ids = [...new Set(leaseTenants.map((lt) => lt.membership.userId))];
      return ids.length > 0 ? ids : [fallbackTenantUserId];
    }

    const landlord = await tx.membership.findFirst({
      where: { orgId, role: 'landlord', status: 'active' },
      select: { userId: true },
    });
    const assignee = assignedTo
      ? await tx.membership.findFirst({
          where: { orgId, id: assignedTo, status: 'active' },
          select: { userId: true },
        })
      : null;

    const ids = [assignee?.userId, landlord?.userId].filter((id): id is string => Boolean(id));
    return [...new Set(ids)];
  }

  async createRequest(
    ctx: MaintenanceContext,
    input: CreateMaintenanceRequestInput,
  ): Promise<MaintenanceRequestResponse> {
    if (ctx.role !== 'tenant') {
      throw ApiError.forbidden('Only tenants can submit maintenance requests');
    }

    const result = await this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const leaseTenant = await tx.leaseTenant.findFirst({
        where: {
          orgId: ctx.orgId,
          leaseId: input.leaseId,
          membership: {
            id: ctx.membershipId,
            userId: ctx.userId,
            orgId: ctx.orgId,
            status: 'active',
          },
          lease: {
            status: { in: ['active', 'notice'] },
          },
        },
        include: {
          lease: {
            select: {
              id: true,
              unitId: true,
              unit: {
                select: {
                  label: true,
                  buildingId: true,
                },
              },
            },
          },
        },
      });

      if (!leaseTenant) {
        throw ApiError.notFound('Active lease not found');
      }

      await this.validatePhotoFiles(tx, ctx, input.photoFileIds, 'photoFileIds');

      const now = clock.now();
      const created = await tx.maintenanceRequest.create({
        data: {
          orgId: ctx.orgId,
          buildingId: leaseTenant.lease.unit.buildingId,
          unitId: leaseTenant.lease.unitId,
          leaseId: leaseTenant.lease.id,
          createdBy: ctx.userId,
          category: input.category,
          priority: input.priority,
          title: input.title,
          description: input.description,
          status: 'open',
          createdAt: now,
          updatedAt: now,
        },
      });

      const createdEvent = await tx.maintenanceEvent.create({
        data: {
          orgId: ctx.orgId,
          requestId: created.id,
          actorId: ctx.userId,
          kind: 'created',
          createdAt: now,
        },
      });

      for (const fileId of input.photoFileIds) {
        await tx.maintenanceEvent.create({
          data: {
            orgId: ctx.orgId,
            requestId: created.id,
            actorId: ctx.userId,
            kind: 'photo',
            fileId,
            createdAt: now,
          },
        });
      }

      await tx.outboxMessage.createMany({
        data: [
          {
            orgId: ctx.orgId,
            type: 'maintenance.created',
            payload: {
              requestId: created.id,
              buildingId: created.buildingId,
              title: created.title,
              unitLabel: leaseTenant.lease.unit.label,
              createdBy: ctx.userId,
              link: `/l/maintenance?request=${created.id}`,
            },
          },
        ],
      });

      const hydrated = await tx.maintenanceRequest.findFirst({
        where: { id: created.id, orgId: ctx.orgId },
        include: REQUEST_INCLUDE,
      });

      if (!hydrated) {
        throw ApiError.notFound('Maintenance request not found');
      }

      return {
        request: formatRequest(hydrated),
        eventId: createdEvent.id,
      };
    });

    emitMaintenanceUpdated({
      orgId: ctx.orgId,
      requestId: result.request.id,
      buildingId: result.request.buildingId,
      status: result.request.status,
      eventId: result.eventId,
    });

    return result.request;
  }

  async listRequests(
    ctx: MaintenanceContext,
    query: Partial<ListMaintenanceQuery> = {},
  ): Promise<{ items: MaintenanceRequestResponse[]; nextCursor: string | null }> {
    const limit = query.limit ?? PAGE_LIMIT_DEFAULT;

    return this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const visibilityWhere: Prisma.MaintenanceRequestWhereInput = {
        orgId: ctx.orgId,
      };

      if (ctx.role === 'caretaker') {
        const assignments = await tx.caretakerBuilding.findMany({
          where: { orgId: ctx.orgId, membershipId: ctx.membershipId },
          select: { buildingId: true },
        });
        const buildingIds = assignments.map((a) => a.buildingId);
        if (buildingIds.length === 0) {
          return { items: [], nextCursor: null };
        }
        if (query.buildingId) {
          if (!buildingIds.includes(query.buildingId)) {
            return { items: [], nextCursor: null };
          }
          visibilityWhere.buildingId = query.buildingId;
        } else {
          visibilityWhere.buildingId = { in: buildingIds };
        }
      } else if (ctx.role === 'tenant') {
        const leaseTenants = await tx.leaseTenant.findMany({
          where: { orgId: ctx.orgId, membershipId: ctx.membershipId },
          select: { leaseId: true },
        });
        const leaseIds = leaseTenants.map((lt) => lt.leaseId);
        if (leaseIds.length === 0) {
          return { items: [], nextCursor: null };
        }
        visibilityWhere.leaseId = { in: leaseIds };
        if (query.buildingId) {
          visibilityWhere.buildingId = query.buildingId;
        }
      } else if (query.buildingId) {
        visibilityWhere.buildingId = query.buildingId;
      }

      if (query.status) {
        visibilityWhere.status = query.status;
      } else if (query.active === true) {
        visibilityWhere.status = { in: ['open', 'assigned', 'in_progress', 'resolved'] };
      }
      if (query.priority) {
        visibilityWhere.priority = query.priority;
      }
      if (query.assignedToMe === true) {
        visibilityWhere.assignedTo = ctx.membershipId;
      }

      let where: Prisma.MaintenanceRequestWhereInput = visibilityWhere;
      const listOrder: ListOrder =
        query.status === 'closed' ? 'closed' : ctx.role === 'tenant' ? 'newest' : 'queue';

      if (query.cursor) {
        if (!isUuid(query.cursor)) {
          return { items: [], nextCursor: null };
        }
        const cursorRow = await tx.maintenanceRequest.findFirst({
          where: { ...visibilityWhere, id: query.cursor },
          select: { id: true, priority: true, createdAt: true, closedAt: true },
        });
        if (!cursorRow) {
          return { items: [], nextCursor: null };
        }
        where = {
          AND: [visibilityWhere, buildCursorWhere(listOrder, cursorRow)],
        };
      }

      const rows = await tx.maintenanceRequest.findMany({
        where,
        orderBy: ORDER_BY[listOrder],
        take: limit + 1,
        include: REQUEST_INCLUDE,
      });

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore && items.length > 0 ? items[items.length - 1]!.id : null;

      return {
        items: items.map((row) => formatRequest(row)),
        nextCursor,
      };
    });
  }

  async getRequest(ctx: MaintenanceContext, requestId: string): Promise<MaintenanceDetailResponse> {
    return this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const req = await tx.maintenanceRequest.findFirst({
        where: { id: requestId, orgId: ctx.orgId },
        include: DETAIL_INCLUDE,
      });

      if (!req) {
        throw ApiError.notFound('Maintenance request not found');
      }

      await this.assertRequestVisible(tx, ctx, req);

      const actions = allowedActions(req.status as MaintenanceStatus, {
        actor: ctx.role as DomainActor,
        now: clock.now(),
        resolvedAt: req.resolvedAt,
        hasAssignee: req.assignedTo !== null,
      });

      return {
        ...formatRequest(req),
        events: req.events.map(formatEvent),
        allowedActions: actions,
      };
    });
  }

  async assignRequest(
    ctx: MaintenanceContext,
    requestId: string,
    input: AssignMaintenanceInput,
  ): Promise<MaintenanceRequestResponse> {
    if (ctx.role !== 'landlord' && ctx.role !== 'caretaker') {
      throw ApiError.forbidden('Only landlords and caretakers can assign maintenance requests');
    }

    const result = await this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const req = await this.lockAndFetchRequest(tx, ctx, requestId);

      const assignResult = domainAssign(req.status as MaintenanceStatus, {
        actor: ctx.role as DomainActor,
      });
      if (!assignResult.ok) {
        throw new ApiError(
          ErrorCode.INVALID_TRANSITION,
          `Cannot assign maintenance request in ${req.status} status`,
        );
      }

      const targetCaretaker = await tx.membership.findFirst({
        where: {
          id: input.membershipId,
          orgId: ctx.orgId,
          role: 'caretaker',
          status: 'active',
          caretakerBuildings: {
            some: {
              orgId: ctx.orgId,
              buildingId: req.buildingId,
            },
          },
        },
        select: {
          id: true,
          user: { select: { fullName: true } },
        },
      });

      if (!targetCaretaker) {
        throw ApiError.validation([
          {
            path: 'membershipId',
            message: 'Assignee must be an active caretaker assigned to this building',
          },
        ]);
      }

      const now = clock.now();
      const updated = await tx.maintenanceRequest.update({
        where: { id: req.id },
        data: {
          status: assignResult.status,
          assignedTo: targetCaretaker.id,
          updatedAt: now,
        },
        include: REQUEST_INCLUDE,
      });

      const assignedEvent = await tx.maintenanceEvent.create({
        data: {
          orgId: ctx.orgId,
          requestId: req.id,
          actorId: ctx.userId,
          kind: 'assigned',
          body: targetCaretaker.user.fullName,
          createdAt: now,
        },
      });

      const recipientUserIds = await this.resolveOutboxRecipients(
        tx,
        ctx.orgId,
        req.leaseId,
        targetCaretaker.id,
        req.createdBy,
        'tenant',
      );

      await tx.outboxMessage.createMany({
        data: [
          {
            orgId: ctx.orgId,
            type: 'maintenance.updated',
            payload: {
              requestId: req.id,
              buildingId: req.buildingId,
              status: assignResult.status,
              title: req.title,
              unitLabel: req.unit.label,
              body: `Assigned to ${targetCaretaker.user.fullName}.`,
              link: `/t/requests/${req.id}`,
              recipientUserIds,
            },
          },
        ],
      });

      return {
        request: formatRequest(updated),
        eventId: assignedEvent.id,
      };
    });

    emitMaintenanceUpdated({
      orgId: ctx.orgId,
      requestId: result.request.id,
      buildingId: result.request.buildingId,
      status: result.request.status,
      eventId: result.eventId,
    });

    return result.request;
  }

  async changeStatus(
    ctx: MaintenanceContext,
    requestId: string,
    input: MaintenanceStatusChangeInput,
  ): Promise<MaintenanceRequestResponse> {
    const result = await this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const req = await this.lockAndFetchRequest(tx, ctx, requestId);
      const now = clock.now();

      const transitionResult = domainTransition(
        req.status as MaintenanceStatus,
        input.to as MaintenanceStatus,
        {
          actor: ctx.role as DomainActor,
          now,
          resolvedAt: req.resolvedAt,
          hasAssignee: req.assignedTo !== null,
        },
      );

      if (!transitionResult.ok) {
        throw new ApiError(
          ErrorCode.INVALID_TRANSITION,
          `Cannot transition maintenance request from ${req.status} to ${input.to}`,
        );
      }

      const updateData: Prisma.MaintenanceRequestUncheckedUpdateInput = {
        status: transitionResult.status,
        updatedAt: now,
      };

      if (transitionResult.status === 'resolved') {
        updateData.resolvedAt = now;
      } else if (transitionResult.status === 'closed') {
        updateData.closedAt = now;
      } else if (transitionResult.status === 'open') {
        updateData.resolvedAt = null;
        updateData.assignedTo = null;
        updateData.reopenCount = { increment: 1 };
      }

      const updated = await tx.maintenanceRequest.update({
        where: { id: req.id },
        data: updateData,
        include: REQUEST_INCLUDE,
      });

      const noteBody = input.note && input.note.length > 0 ? input.note : null;

      const statusEvent = await tx.maintenanceEvent.create({
        data: {
          orgId: ctx.orgId,
          requestId: req.id,
          actorId: ctx.userId,
          kind: 'status',
          fromStatus: req.status,
          toStatus: transitionResult.status,
          body: noteBody,
          createdAt: now,
        },
      });

      const outboxTarget = ctx.role === 'tenant' ? 'staff' : 'tenant';
      const recipientUserIds = await this.resolveOutboxRecipients(
        tx,
        ctx.orgId,
        req.leaseId,
        req.assignedTo,
        req.createdBy,
        outboxTarget,
      );

      const link = outboxTarget === 'tenant' ? `/t/requests/${req.id}` : `/l/maintenance?request=${req.id}`;

      await tx.outboxMessage.createMany({
        data: [
          {
            orgId: ctx.orgId,
            type: 'maintenance.updated',
            payload: {
              requestId: req.id,
              buildingId: req.buildingId,
              status: transitionResult.status,
              title: req.title,
              unitLabel: req.unit.label,
              body: noteBody ?? `Status changed from ${req.status} to ${transitionResult.status}.`,
              link,
              recipientUserIds,
            },
          },
        ],
      });

      return {
        request: formatRequest(updated),
        eventId: statusEvent.id,
      };
    });

    emitMaintenanceUpdated({
      orgId: ctx.orgId,
      requestId: result.request.id,
      buildingId: result.request.buildingId,
      status: result.request.status,
      eventId: result.eventId,
    });

    return result.request;
  }

  async addComment(
    ctx: MaintenanceContext,
    requestId: string,
    input: MaintenanceCommentInput,
  ): Promise<MaintenanceEventResponse> {
    const result = await this.prisma.$tx(this.toTenantCtx(ctx), async (tx) => {
      const req = await this.lockAndFetchRequest(tx, ctx, requestId);

      if (req.status === 'closed') {
        throw new ApiError(ErrorCode.INVALID_TRANSITION, 'Cannot comment on a closed maintenance request');
      }

      if (input.fileId) {
        await this.validatePhotoFiles(tx, ctx, [input.fileId], 'fileId');
      }

      const now = clock.now();
      const commentEvent = await tx.maintenanceEvent.create({
        data: {
          orgId: ctx.orgId,
          requestId: req.id,
          actorId: ctx.userId,
          kind: 'comment',
          body: input.body,
          fileId: input.fileId ?? null,
          createdAt: now,
        },
        include: {
          actor: { select: { id: true, fullName: true } },
        },
      });

      await tx.maintenanceRequest.update({
        where: { id: req.id },
        data: { updatedAt: now },
      });

      const outboxTarget = ctx.role === 'tenant' ? 'staff' : 'tenant';
      const recipientUserIds = await this.resolveOutboxRecipients(
        tx,
        ctx.orgId,
        req.leaseId,
        req.assignedTo,
        req.createdBy,
        outboxTarget,
      );

      const link = outboxTarget === 'tenant' ? `/t/requests/${req.id}` : `/l/maintenance?request=${req.id}`;

      await tx.outboxMessage.createMany({
        data: [
          {
            orgId: ctx.orgId,
            type: 'maintenance.updated',
            payload: {
              requestId: req.id,
              buildingId: req.buildingId,
              status: req.status,
              title: req.title,
              unitLabel: req.unit.label,
              body: input.body,
              link,
              recipientUserIds,
            },
          },
        ],
      });

      return {
        event: formatEvent(commentEvent),
        buildingId: req.buildingId,
        status: req.status,
      };
    });

    emitMaintenanceUpdated({
      orgId: ctx.orgId,
      requestId,
      buildingId: result.buildingId,
      status: result.status,
      eventId: result.event.id,
    });

    return result.event;
  }
}
