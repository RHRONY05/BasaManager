import { randomBytes } from 'node:crypto';
import type { UpdateOrgRequest } from '@bm/shared/api/org';
import { ErrorCode } from '@bm/shared/errors';
import type { Db, TenantCtx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import { sha256 } from '../../lib/tokens';
import { deliverOutboxNow } from '../../config/mailer';
import { createLogger } from '../../lib/logger';
import { unlimitedMail, type MailLimiter } from '../../lib/mailLimiter';
import { emitSessionRevoked, leaveOrgRoom, updateCaretakerBuildingRooms } from '../../realtime/emit';

const logger = createLogger({ level: 'info' });

/** Staff invites one organisation may send per rolling 24 hours (V16 M1); the next one is 429 RATE_LIMITED. */
export const ORG_INVITES_PER_DAY = 50;

export class OrgsService {
  constructor(
    private readonly prisma: Db,
    /** Per-recipient mail budget (V16 M1); routes pass the Redis one. */
    private readonly mailLimiter: MailLimiter = unlimitedMail,
  ) {}

  /**
   * Retrieves the current organisation details under tenant context.
   */
  async getOrg(tenantCtx: TenantCtx) {
    const org = await this.prisma.$tx(tenantCtx, async (tx) => {
      return tx.organization.findUnique({
        where: { id: tenantCtx.orgId! },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
        },
      });
    });

    if (!org) {
      throw ApiError.notFound('Organization not found');
    }

    return org;
  }

  /**
   * Updates organization name under tenant context (landlord only).
   */
  async updateOrg(tenantCtx: TenantCtx, data: UpdateOrgRequest) {
    const org = await this.prisma.$tx(tenantCtx, async (tx) => {
      return tx.organization.update({
        where: { id: tenantCtx.orgId! },
        data: {
          name: data.name.trim(),
        },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
        },
      });
    });

    return org;
  }

  /**
   * Retrieves all members of the organization with user info and caretaker assigned buildings.
   */
  async getMembers(tenantCtx: TenantCtx) {
    const members = await this.prisma.$tx(tenantCtx, async (tx) => {
      return tx.membership.findMany({
        where: { orgId: tenantCtx.orgId! },
        include: {
          user: {
            select: {
              fullName: true,
              email: true,
              phone: true,
            },
          },
          caretakerBuildings: {
            select: {
              buildingId: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
    });

    return members.map((m) => ({
      id: m.id,
      userId: m.userId,
      role: m.role,
      status: m.status,
      user: {
        fullName: m.user.fullName,
        email: m.user.email,
        phone: m.user.phone,
      },
      ...(m.role === 'caretaker' ? { buildingIds: m.caretakerBuildings.map((cb) => cb.buildingId) } : {}),
      createdAt: m.createdAt,
    }));
  }

  /**
   * Invites a new caretaker to the organization with assigned buildings.
   */
  async inviteCaretaker(
    tenantCtx: TenantCtx,
    data: { email: string; role: 'caretaker'; buildingIds: string[] },
  ) {
    if (data.role !== 'caretaker') {
      throw ApiError.validation([
        { path: 'role', message: "Only role 'caretaker' can be invited via organization invites" },
      ]);
    }

    const email = data.email.toLowerCase().trim();

    const result = await this.prisma.$tx(tenantCtx, async (tx) => {
      // Reject if user is already an active member of this organization
      const existingMember = await tx.membership.findFirst({
        where: {
          orgId: tenantCtx.orgId!,
          user: { email },
          status: 'active',
        },
      });
      if (existingMember) {
        throw ApiError.conflict('User is already an active member of this organization');
      }

      // Validate buildingIds if provided (must belong to this org and not be archived)
      if (data.buildingIds && data.buildingIds.length > 0) {
        const bCount = await tx.building.count({
          where: {
            orgId: tenantCtx.orgId!,
            id: { in: data.buildingIds },
            archivedAt: null,
          },
        });
        if (bCount !== data.buildingIds.length) {
          throw ApiError.validation([
            {
              path: 'buildingIds',
              message: 'One or more building IDs are invalid, archived, or belong to another organization',
            },
          ]);
        }
      }

      // Serialise invites of one org (transaction-scoped advisory lock) so parallel requests cannot both pass
      // the daily cap with the same count.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'org_invites:' + tenantCtx.orgId!}))`;
      const sentToday = await tx.invitation.count({
        where: {
          orgId: tenantCtx.orgId!,
          role: 'caretaker',
          createdAt: { gt: new Date(clock.now().getTime() - 24 * 3600 * 1000) },
        },
      });
      if (sentToday >= ORG_INVITES_PER_DAY) {
        throw new ApiError(
          ErrorCode.RATE_LIMITED,
          `An organisation can send at most ${ORG_INVITES_PER_DAY} staff invites a day. Please try again tomorrow.`,
        );
      }

      // Check for active open invitation for this email and role
      const openInvite = await tx.invitation.findFirst({
        where: {
          orgId: tenantCtx.orgId!,
          email,
          role: 'caretaker',
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: clock.now() },
        },
      });

      if (openInvite) {
        throw ApiError.conflict('An active invitation already exists for this email and role');
      }

      const openTenantInvite = await tx.invitation.findFirst({
        where: {
          orgId: tenantCtx.orgId!,
          email,
          role: 'tenant',
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: clock.now() },
        },
      });

      if (openTenantInvite) {
        throw ApiError.conflict('An active tenant invitation already exists for this email');
      }

      // Auto-revoke any expired unrevoked invites so the partial unique index allows the new one
      await tx.invitation.updateMany({
        where: {
          orgId: tenantCtx.orgId!,
          email,
          role: 'caretaker',
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { lte: clock.now() },
        },
        data: { revokedAt: clock.now() },
      });

      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(clock.now().getTime() + 7 * 24 * 3600 * 1000);

      const inv = await tx.invitation.create({
        data: {
          orgId: tenantCtx.orgId!,
          email,
          role: 'caretaker',
          buildingIds: data.buildingIds || [],
          tokenHash,
          expiresAt,
          invitedBy: tenantCtx.userId!,
        },
        select: {
          id: true,
          email: true,
          role: true,
          buildingIds: true,
          expiresAt: true,
          createdAt: true,
        },
      });

      // Over the per-recipient mail budget: the invite is created (the link works), only the mail is skipped.
      const sendMail = await this.mailLimiter.allow(inv.email);
      if (!sendMail) return { inv, rawToken, sendMail };

      // Enqueue invite email outbox message
      await tx.outboxMessage.createMany({
        data: [
          {
            orgId: tenantCtx.orgId!,
            type: 'invite.sent',
            payload: {
              invitationId: inv.id,
              email: inv.email,
              role: inv.role,
              buildingIds: inv.buildingIds,
              token: rawToken,
            },
          },
        ],
      });

      return { inv, rawToken, sendMail };
    });

    if (!result.sendMail) return result.inv;

    await deliverOutboxNow([
      {
        type: 'invite.sent',
        payload: {
          invitationId: result.inv.id,
          email: result.inv.email,
          role: result.inv.role,
          buildingIds: result.inv.buildingIds,
          token: result.rawToken,
        },
      },
    ]).catch((err) => {
      logger.warn(
        { err, email: result.inv.email, invitationId: result.inv.id },
        'Immediate delivery of invite outbox failed; worker will retry',
      );
    });

    return result.inv;
  }

  /**
   * Lists pending invitations for the current organization.
   */
  async getInvites(tenantCtx: TenantCtx) {
    return this.prisma.$tx(tenantCtx, async (tx) => {
      return tx.invitation.findMany({
        where: {
          orgId: tenantCtx.orgId!,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: clock.now() },
        },
        select: {
          id: true,
          email: true,
          role: true,
          buildingIds: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    });
  }

  /**
   * Revokes a pending invitation.
   */
  async revokeInvite(tenantCtx: TenantCtx, inviteId: string) {
    return this.prisma.$tx(tenantCtx, async (tx) => {
      const inv = await tx.invitation.findFirst({
        where: {
          id: inviteId,
          orgId: tenantCtx.orgId!,
        },
      });

      if (!inv) {
        throw ApiError.notFound('Invitation not found');
      }

      if (inv.acceptedAt !== null) {
        throw ApiError.conflict('Cannot revoke an invitation that has already been accepted');
      }

      if (inv.revokedAt !== null) {
        throw ApiError.conflict('Invitation is already revoked');
      }

      await tx.invitation.update({
        where: { id: inviteId },
        data: { revokedAt: clock.now() },
      });

      return { success: true };
    });
  }

  /**
   * Updates assigned buildings for a caretaker.
   */
  async updateCaretakerBuildings(
    tenantCtx: TenantCtx,
    membershipId: string,
    data: { buildingIds: string[] },
  ) {
    const result = await this.prisma.$tx(tenantCtx, async (tx) => {
      const m = await tx.membership.findFirst({
        where: {
          id: membershipId,
          orgId: tenantCtx.orgId!,
        },
      });

      if (!m || m.status === 'removed') {
        throw ApiError.notFound('Member not found');
      }

      if (m.role !== 'caretaker') {
        throw ApiError.badRequest(
          ErrorCode.VALIDATION_FAILED,
          'Building assignment is only applicable to caretakers',
        );
      }

      if (data.buildingIds && data.buildingIds.length > 0) {
        const bCount = await tx.building.count({
          where: {
            orgId: tenantCtx.orgId!,
            id: { in: data.buildingIds },
            archivedAt: null,
          },
        });
        if (bCount !== data.buildingIds.length) {
          throw ApiError.validation([
            {
              path: 'buildingIds',
              message: 'One or more building IDs do not belong to this organization or are archived',
            },
          ]);
        }
      }

      const previous = await tx.caretakerBuilding.findMany({
        where: { orgId: tenantCtx.orgId!, membershipId },
        select: { buildingId: true },
      });

      await tx.caretakerBuilding.deleteMany({
        where: {
          orgId: tenantCtx.orgId!,
          membershipId,
        },
      });

      for (const buildingId of data.buildingIds) {
        await tx.caretakerBuilding.create({
          data: {
            orgId: tenantCtx.orgId!,
            membershipId,
            buildingId,
          },
        });
      }

      const allBuildings = await tx.building.findMany({
        where: {
          orgId: tenantCtx.orgId!,
          archivedAt: null,
        },
        select: { id: true },
      });

      // Buildings the caretaker just lost: their sockets must also leave the request rooms inside them (#40)
      const unassignedBuildingIds = previous
        .map((p) => p.buildingId)
        .filter((id) => !data.buildingIds.includes(id));
      const unassignedRequests =
        unassignedBuildingIds.length > 0
          ? await tx.maintenanceRequest.findMany({
              where: { orgId: tenantCtx.orgId!, buildingId: { in: unassignedBuildingIds } },
              select: { id: true },
            })
          : [];

      return {
        membershipId,
        userId: m.userId,
        buildingIds: data.buildingIds,
        removedBuildingIds: [...new Set([...allBuildings.map((b) => b.id), ...unassignedBuildingIds])],
        removedRequestIds: unassignedRequests.map((r) => r.id),
      };
    });

    if (result.userId) {
      await updateCaretakerBuildingRooms(
        result.userId,
        result.buildingIds,
        result.removedBuildingIds,
        result.removedRequestIds,
      );
    }

    return { membershipId: result.membershipId, buildingIds: result.buildingIds };
  }

  /**
   * Soft-removes a member from the organization (cannot remove landlord or tenant).
   */
  async removeMember(tenantCtx: TenantCtx, membershipId: string) {
    const result = await this.prisma.$tx(tenantCtx, async (tx) => {
      const m = await tx.membership.findFirst({
        where: {
          id: membershipId,
          orgId: tenantCtx.orgId!,
        },
      });

      if (!m || m.status === 'removed') {
        throw ApiError.notFound('Member not found');
      }

      if (m.role === 'landlord') {
        throw ApiError.badRequest(ErrorCode.VALIDATION_FAILED, 'Cannot remove the organization landlord');
      }

      if (m.role === 'tenant') {
        throw ApiError.badRequest(
          ErrorCode.VALIDATION_FAILED,
          'Cannot remove a tenant directly; end their active lease instead',
        );
      }

      await tx.membership.update({
        where: { id: membershipId },
        data: {
          status: 'removed',
          removedAt: clock.now(),
        },
      });

      await tx.caretakerBuilding.deleteMany({
        where: {
          orgId: tenantCtx.orgId!,
          membershipId,
        },
      });

      return { success: true, userId: m.userId };
    });

    if (result.userId) {
      await leaveOrgRoom(result.userId, tenantCtx.orgId!);
      await emitSessionRevoked(result.userId);
    }

    return { success: true };
  }
}
