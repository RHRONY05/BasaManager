import { z } from 'zod';
import { uuidSchema } from '@bm/shared/api/common';
import type {
  AdminHealthDto,
  AdminOrgDto,
  AdminOrgStatusDto,
  AdminOrgsQuery,
  HealthItemDto,
  SuspendOrgRequest,
} from '@bm/shared/api/admin';
import type { OrgStatus } from '@bm/shared/enums';
import { ErrorCode } from '@bm/shared/errors';
import { Prisma, type Db, type Tx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';

const cursorPayloadSchema = z.object({
  createdAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid timestamp'),
  id: uuidSchema,
});

interface AdminOrgOverviewRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  is_demo: boolean;
  created_at: Date | string;
  building_count: number | bigint;
  unit_count: number | bigint;
  active_lease_count: number | bigint;
  member_count: number | bigint;
}

interface AdminHealthViewRow {
  kind: string;
  id: string;
  org_id: string | null;
  name: string;
  status: string;
  attempts: number | null;
  at: Date | string;
  finished_at: Date | string | null;
}

interface AdminHealthCountRow {
  orgs: number | bigint;
  suspended_orgs: number | bigint;
}

interface AdminOutboxCountsRow {
  pending: number | bigint;
  failed: number | bigint;
}

interface LockedOrgRow {
  id: string;
  name: string;
  status: string;
  created_by: string;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[!%_]/g, '!$&');
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = cursorPayloadSchema.parse(JSON.parse(raw));
    return {
      createdAt: new Date(parsed.createdAt),
      id: parsed.id,
    };
  } catch {
    throw ApiError.validation([{ path: 'cursor', message: 'Invalid pagination cursor' }]);
  }
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapAdminOrg(row: AdminOrgOverviewRow): AdminOrgDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status as OrgStatus,
    isDemo: Boolean(row.is_demo),
    createdAt: toIsoString(row.created_at),
    buildingCount: Number(row.building_count),
    unitCount: Number(row.unit_count),
    activeLeaseCount: Number(row.active_lease_count),
    memberCount: Number(row.member_count),
  };
}

function mapHealthItem(row: AdminHealthViewRow): HealthItemDto {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    status: row.status,
    attempts: row.attempts === null ? null : Number(row.attempts),
    at: toIsoString(row.at),
    finishedAt: row.finished_at === null ? null : toIsoString(row.finished_at),
  };
}

export class AdminService {
  constructor(private readonly prisma: Db) {}

  async listOrgs(
    adminUserId: string,
    query: AdminOrgsQuery,
  ): Promise<{ items: AdminOrgDto[]; nextCursor: string | null }> {
    const limit = query.limit ?? 25;
    const take = limit + 1;
    const decodedCursor = query.cursor ? decodeCursor(query.cursor) : null;
    const search = query.q?.trim() ?? '';
    const likePattern = search ? `%${escapeLikePattern(search)}%` : null;

    const conditions: Prisma.Sql[] = [];
    if (likePattern !== null) {
      conditions.push(
        Prisma.sql`(name ILIKE ${likePattern} ESCAPE '!' OR slug ILIKE ${likePattern} ESCAPE '!')`,
      );
    }
    if (decodedCursor !== null) {
      conditions.push(
        Prisma.sql`(created_at, id) < (${decodedCursor.createdAt}::timestamptz, ${decodedCursor.id}::uuid)`,
      );
    }

    const whereClause =
      conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty;

    const rows = await this.prisma.$tx(
      { orgId: null, userId: adminUserId, role: null, isAdmin: true },
      async (tx: Tx) => {
        return tx.$queryRaw<AdminOrgOverviewRow[]>(Prisma.sql`
          SELECT
            id,
            name,
            slug,
            status::text AS status,
            is_demo,
            created_at,
            building_count,
            unit_count,
            active_lease_count,
            member_count
          FROM admin_org_overview
          ${whereClause}
          ORDER BY created_at DESC, id DESC
          LIMIT ${take}
        `);
      },
    );

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = sliced.map(mapAdminOrg);
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;

    return { items, nextCursor };
  }

  async suspendOrg(adminUserId: string, orgId: string, body: SuspendOrgRequest): Promise<AdminOrgStatusDto> {
    return this.prisma.$tx(
      { orgId: null, userId: adminUserId, role: null, isAdmin: true },
      async (tx: Tx) => {
        const locked = await tx.$queryRaw<LockedOrgRow[]>`
          SELECT id, name, status::text AS status, created_by
          FROM organizations
          WHERE id = ${orgId}::uuid
          FOR UPDATE
        `;

        const org = locked[0];
        if (!org) {
          throw ApiError.notFound('Organization not found');
        }
        if (org.status === 'suspended') {
          throw new ApiError(ErrorCode.INVALID_TRANSITION, 'Organization is already suspended');
        }

        await tx.organization.update({
          where: { id: orgId },
          data: { status: 'suspended' },
        });

        // Admin context has no org (03-DATABASE): memberships are not readable here, so the recipient is the org's
        // creator (its landlord). The outbox row has org_id NULL (the insert policy only allows NULL or the tx org)
        // and carries the target in payload.orgId; the worker resolves the org and checks active membership from it.
        await tx.outboxMessage.createMany({
          data: [
            {
              orgId: null,
              type: 'org.suspended',
              payload: {
                orgId,
                reason: body.reason,
                orgName: org.name,
                recipientUserIds: [org.created_by],
              },
            },
          ],
        });

        return {
          id: orgId,
          status: 'suspended',
        };
      },
    );
  }

  async reactivateOrg(adminUserId: string, orgId: string, _reason?: string): Promise<AdminOrgStatusDto> {
    return this.prisma.$tx(
      { orgId: null, userId: adminUserId, role: null, isAdmin: true },
      async (tx: Tx) => {
        const locked = await tx.$queryRaw<LockedOrgRow[]>`
          SELECT id, name, status::text AS status, created_by
          FROM organizations
          WHERE id = ${orgId}::uuid
          FOR UPDATE
        `;

        const org = locked[0];
        if (!org) {
          throw ApiError.notFound('Organization not found');
        }
        if (org.status !== 'suspended') {
          throw new ApiError(ErrorCode.INVALID_TRANSITION, 'Organization is not suspended');
        }

        await tx.organization.update({
          where: { id: orgId },
          data: { status: 'active' },
        });

        return {
          id: orgId,
          status: 'active',
        };
      },
    );
  }

  async getHealth(adminUserId: string): Promise<AdminHealthDto> {
    return this.prisma.$tx(
      { orgId: null, userId: adminUserId, role: null, isAdmin: true },
      async (tx: Tx) => {
        const countRows = await tx.$queryRaw<AdminHealthCountRow[]>`
          SELECT
            COUNT(*)::int AS orgs,
            COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended_orgs
          FROM admin_org_overview
        `;

        const outboxCountRows = await tx.$queryRaw<AdminOutboxCountsRow[]>`
          SELECT pending, failed
          FROM admin_outbox_counts
        `;

        const jobRunRows = await tx.$queryRaw<AdminHealthViewRow[]>`
          SELECT kind, id, org_id, name, status, attempts, at, finished_at
          FROM admin_health
          WHERE kind = 'job_run'
          ORDER BY at DESC, id DESC
          LIMIT 50
        `;

        const alertRows = await tx.$queryRaw<AdminHealthViewRow[]>`
          SELECT kind, id, org_id, name, status, attempts, at, finished_at
          FROM admin_health
          WHERE kind IN ('outbox_failed', 'intent_flagged', 'intent_stuck')
          ORDER BY at DESC, id DESC
        `;

        const failedOutbox: HealthItemDto[] = [];
        const flaggedIntents: HealthItemDto[] = [];
        const stuckIntents: HealthItemDto[] = [];

        for (const row of alertRows) {
          const item = mapHealthItem(row);
          if (row.kind === 'outbox_failed') failedOutbox.push(item);
          else if (row.kind === 'intent_flagged') flaggedIntents.push(item);
          else if (row.kind === 'intent_stuck') stuckIntents.push(item);
        }

        const countsRow = countRows[0];
        const outboxCountsRow = outboxCountRows[0];

        return {
          jobRuns: jobRunRows.map(mapHealthItem),
          failedOutbox,
          flaggedIntents,
          stuckIntents,
          counts: {
            orgs: Number(countsRow?.orgs ?? 0),
            suspendedOrgs: Number(countsRow?.suspended_orgs ?? 0),
            outboxPending: Number(outboxCountsRow?.pending ?? 0),
            outboxFailed: Number(outboxCountsRow?.failed ?? failedOutbox.length),
          },
        };
      },
    );
  }
}
