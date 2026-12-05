import { PAGE_LIMIT_DEFAULT } from '@bm/shared/api/common';
import type {
  CreateNoticeRequest,
  ListNoticesQuery,
  NoticeDto,
  UpdateNoticeRequest,
} from '@bm/shared/api/notices';
import type { Db, Prisma, TenantCtx, Tx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import { emitNoticePosted } from '../../realtime/emit';

interface NoticeRowWithRelations {
  id: string;
  orgId: string;
  buildingId: string;
  title: string;
  body: string;
  pinned: boolean;
  expiresAt: Date | null;
  createdBy: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  building: { name: string };
  creator: { id: string; fullName: string };
}

function toNoticeDto(row: NoticeRowWithRelations): NoticeDto {
  return {
    id: row.id,
    buildingId: row.buildingId,
    buildingName: row.building.name,
    title: row.title,
    body: row.body,
    pinned: row.pinned,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdBy: {
      id: row.creator.id,
      fullName: row.creator.fullName,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Resolves the building IDs visible to the caller, or `null` when all org buildings are visible.
 */
async function resolveVisibleBuildingIds(
  tx: Tx,
  ctx: TenantCtx,
  membershipId: string,
): Promise<string[] | null> {
  if (!ctx.orgId) return [];
  if (ctx.role === 'landlord') return null;

  if (ctx.role === 'caretaker') {
    const rows = await tx.caretakerBuilding.findMany({
      where: { orgId: ctx.orgId, membershipId },
      select: { buildingId: true },
    });
    return rows.map((r) => r.buildingId);
  }

  if (ctx.role === 'tenant') {
    const rows = await tx.leaseTenant.findMany({
      where: {
        orgId: ctx.orgId,
        membershipId,
        lease: { status: { in: ['active', 'notice'] } },
      },
      select: {
        lease: {
          select: {
            unit: { select: { buildingId: true } },
          },
        },
      },
    });
    return [...new Set(rows.map((r) => r.lease.unit.buildingId))];
  }

  return [];
}

/**
 * Parses and validates that an optional expiry ISO string falls strictly in the future of `now`.
 */
function parseFutureExpiry(expiresAt: string, now: Date): Date {
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now.getTime()) {
    throw ApiError.validation([{ path: 'expiresAt', message: 'Expiry date must be in the future' }]);
  }
  return parsed;
}

/**
 * Building notices service (N5): scoped read, staff posting/editing with outbox + realtime, landlord soft-delete.
 */
export class NoticesService {
  constructor(private readonly prisma: Db) {}

  async listNotices(
    ctx: TenantCtx,
    membershipId: string,
    query: Partial<ListNoticesQuery> = {},
  ): Promise<{ items: NoticeDto[]; nextCursor: string | null }> {
    const orgId = ctx.orgId;
    if (!orgId) {
      return { items: [], nextCursor: null };
    }

    const now = clock.now();
    const limit = query.limit ?? PAGE_LIMIT_DEFAULT;

    return this.prisma.$tx(ctx, async (tx) => {
      const visibleIds = await resolveVisibleBuildingIds(tx, ctx, membershipId);

      let buildingCondition: Prisma.NoticeWhereInput = {};
      if (visibleIds !== null) {
        if (visibleIds.length === 0) {
          return { items: [], nextCursor: null };
        }
        if (query.buildingId) {
          if (!visibleIds.includes(query.buildingId)) {
            return { items: [], nextCursor: null };
          }
          buildingCondition = { buildingId: query.buildingId };
        } else {
          buildingCondition = { buildingId: { in: visibleIds } };
        }
      } else if (query.buildingId) {
        buildingCondition = { buildingId: query.buildingId };
      }

      const conditions: Prisma.NoticeWhereInput[] = [
        { orgId },
        buildingCondition,
        { deletedAt: null },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      ];

      if (query.cursor) {
        const cursorRow = await tx.notice.findFirst({
          where: { AND: [...conditions, { id: query.cursor }] },
          select: { id: true, pinned: true, createdAt: true },
        });
        if (!cursorRow) {
          return { items: [], nextCursor: null };
        }
        if (cursorRow.pinned) {
          conditions.push({
            OR: [
              { pinned: true, createdAt: { lt: cursorRow.createdAt } },
              { pinned: true, createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
              { pinned: false },
            ],
          });
        } else {
          conditions.push({
            pinned: false,
            OR: [
              { createdAt: { lt: cursorRow.createdAt } },
              { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
            ],
          });
        }
      }

      const rows = await tx.notice.findMany({
        where: { AND: conditions },
        include: {
          building: { select: { name: true } },
          creator: { select: { id: true, fullName: true } },
        },
        orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });

      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const items = sliced.map(toNoticeDto);
      const lastItem = items[items.length - 1];
      const nextCursor = hasMore && lastItem ? lastItem.id : null;

      return { items, nextCursor };
    });
  }

  async createNotice(ctx: TenantCtx, membershipId: string, input: CreateNoticeRequest): Promise<NoticeDto> {
    const orgId = ctx.orgId;
    if (!orgId) {
      throw ApiError.notFound('Building not found');
    }
    if (ctx.role !== 'landlord' && ctx.role !== 'caretaker') {
      throw ApiError.forbidden('Only landlords and caretakers can post notices');
    }

    const now = clock.now();
    const expiresAtDate =
      typeof input.expiresAt === 'string' ? parseFutureExpiry(input.expiresAt, now) : null;

    const dto = await this.prisma.$tx(ctx, async (tx) => {
      const building = await tx.building.findFirst({
        where: { id: input.buildingId, orgId, archivedAt: null },
        select: { id: true, name: true },
      });
      if (!building) {
        throw ApiError.notFound('Building not found');
      }

      if (ctx.role === 'caretaker') {
        const assignment = await tx.caretakerBuilding.findFirst({
          where: { orgId, membershipId, buildingId: building.id },
          select: { buildingId: true },
        });
        if (!assignment) {
          throw ApiError.notFound('Building not found');
        }
      }

      const created = await tx.notice.create({
        data: {
          orgId,
          buildingId: building.id,
          title: input.title,
          body: input.body,
          pinned: input.pinned ?? false,
          expiresAt: expiresAtDate,
          createdBy: ctx.userId,
        },
        include: {
          building: { select: { name: true } },
          creator: { select: { id: true, fullName: true } },
        },
      });

      // Single outbox event per notice; worker expands building's live-lease tenants.
      await tx.outboxMessage.createMany({
        data: [
          {
            orgId,
            type: 'notice.posted',
            payload: {
              noticeId: created.id,
              buildingId: building.id,
              buildingName: building.name,
              title: created.title,
              body: created.body,
            },
          },
        ],
      });

      return toNoticeDto(created);
    });

    emitNoticePosted(dto.buildingId, dto.id);
    return dto;
  }

  async updateNotice(
    ctx: TenantCtx,
    membershipId: string,
    noticeId: string,
    input: UpdateNoticeRequest,
  ): Promise<NoticeDto> {
    const orgId = ctx.orgId;
    if (!orgId) {
      throw ApiError.notFound('Notice not found');
    }
    if (ctx.role !== 'landlord' && ctx.role !== 'caretaker') {
      throw ApiError.forbidden('Only landlords and caretakers can edit notices');
    }

    const now = clock.now();
    let expiresAtValue: Date | null | undefined;
    if (input.expiresAt === null) {
      expiresAtValue = null;
    } else if (typeof input.expiresAt === 'string') {
      expiresAtValue = parseFutureExpiry(input.expiresAt, now);
    }

    return this.prisma.$tx(ctx, async (tx) => {
      const existing = await tx.notice.findFirst({
        where: { id: noticeId, orgId, deletedAt: null },
        select: { id: true, buildingId: true },
      });
      if (!existing) {
        throw ApiError.notFound('Notice not found');
      }

      if (ctx.role === 'caretaker') {
        const assignment = await tx.caretakerBuilding.findFirst({
          where: { orgId, membershipId, buildingId: existing.buildingId },
          select: { buildingId: true },
        });
        if (!assignment) {
          throw ApiError.notFound('Notice not found');
        }
      }

      const updated = await tx.notice.update({
        where: { id: existing.id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
          ...(expiresAtValue !== undefined ? { expiresAt: expiresAtValue } : {}),
        },
        include: {
          building: { select: { name: true } },
          creator: { select: { id: true, fullName: true } },
        },
      });

      return toNoticeDto(updated);
    });
  }

  async deleteNotice(ctx: TenantCtx, membershipId: string, noticeId: string): Promise<{ deleted: true }> {
    const orgId = ctx.orgId;
    if (!orgId) {
      throw ApiError.notFound('Notice not found');
    }

    if (ctx.role === 'tenant') {
      throw ApiError.forbidden('Only landlords can delete notices');
    }

    if (ctx.role !== 'landlord' && ctx.role !== 'caretaker') {
      throw ApiError.notFound('Notice not found');
    }

    return this.prisma.$tx(ctx, async (tx) => {
      const existing = await tx.notice.findFirst({
        where: { id: noticeId, orgId, deletedAt: null },
        select: { id: true, buildingId: true },
      });
      if (!existing) {
        throw ApiError.notFound('Notice not found');
      }

      // Check caretaker assignment before returning 403 vs 404 so unassigned caretakers don't learn existence.
      if (ctx.role === 'caretaker') {
        const assignment = await tx.caretakerBuilding.findFirst({
          where: { orgId, membershipId, buildingId: existing.buildingId },
          select: { buildingId: true },
        });
        if (!assignment) {
          throw ApiError.notFound('Notice not found');
        }
        throw ApiError.forbidden('Caretakers cannot delete notices');
      }

      await tx.notice.update({
        where: { id: existing.id },
        data: { deletedAt: clock.now() },
      });

      return { deleted: true };
    });
  }
}
