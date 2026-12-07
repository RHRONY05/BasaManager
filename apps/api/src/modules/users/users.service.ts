import { ErrorCode } from '@bm/shared/errors';
import type { UpdateMeRequest, ChangePasswordRequest, DeleteAccountRequest } from '@bm/shared/api/auth';
import type { Logger } from 'pino';
import type { Db, MembershipRole } from '../../config/db';
import { storage } from '../../config/storage';
import { createLogger } from '../../lib/logger';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import { hashPassword, validatePassword } from '../../lib/passwords';
import { emitSessionRevoked } from '../../realtime/emit';
import { verifyUserPasswordWithLockout } from '../auth/auth.helpers';
import { unlimitedMail, type MailLimiter } from '../../lib/mailLimiter';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UsersService {
  constructor(
    private readonly prisma: Db,
    private readonly logger: Logger = createLogger({ level: 'info' }),
    /** Budget for the "Account locked" alert (V16 review #10); routes pass the Redis one. */
    private readonly alertLimiter: MailLimiter = unlimitedMail,
  ) {}

  /**
   * Retrieves profile of current user and all their active/removed memberships across orgs.
   */
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || user.deletedAt !== null) {
      throw ApiError.unauthenticated('User not found');
    }

    // Read memberships across orgs under user-scoped context (ctx with orgId: null)
    const memberships = await this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      return tx.membership.findMany({
        where: { userId },
        include: { org: true },
        orderBy: { createdAt: 'asc' },
      });
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        emailVerified: user.emailVerifiedAt !== null,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      memberships: memberships.map((m) => ({
        membershipId: m.id,
        orgId: m.orgId,
        orgName: m.org.name,
        orgStatus: m.org.status,
        role: m.role,
        status: m.status,
      })),
    };
  }

  /**
   * Updates profile fields (fullName, phone).
   */
  async updateMe(userId: string, data: UpdateMeRequest) {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
        ...(data.phone !== undefined ? { phone: data.phone } : {}),
      },
    });

    return {
      user: {
        id: updated.id,
        email: updated.email,
        fullName: updated.fullName,
        phone: updated.phone,
        emailVerified: updated.emailVerifiedAt !== null,
        isPlatformAdmin: updated.isPlatformAdmin,
      },
    };
  }

  /**
   * Changes password and revokes all other session families.
   */
  async changePassword(userId: string, currentFamilyId: string, data: ChangePasswordRequest) {
    validatePassword(data.newPassword, 'newPassword');

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.passwordHash) {
      throw new ApiError(ErrorCode.INVALID_CREDENTIALS, 'Invalid current password');
    }

    // V16 L3: the same counter and 15-minute lock as login, so a stolen session cannot guess the password.
    const now = clock.now();
    await verifyUserPasswordWithLockout(this.prisma, user, data.currentPassword, now, {
      invalidMessage: 'Invalid current password',
      alertLimiter: this.alertLimiter,
    });

    const newPasswordHash = await hashPassword(data.newPassword);

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: newPasswordHash },
    });

    // Revoke all other session families
    await this.prisma.session.updateMany({
      where: {
        userId,
        familyId: { not: currentFamilyId },
        revokedAt: null,
      },
      data: {
        revokedAt: now,
        revokeReason: 'password_changed',
      },
    });

    await emitSessionRevoked(userId, { exceptFamilyId: currentFamilyId });

    return { ok: true };
  }

  /**
   * Lists devices (active unrotated sessions) of the user, marking the current session.
   */
  async listSessions(userId: string, currentSessionId: string, currentFamilyId: string) {
    const sessions = await this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        rotatedAt: null,
        expiresAt: { gt: clock.now() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        familyId: true,
        userAgent: true,
        ip: true,
        createdAt: true,
      },
    });

    return sessions.map((s) => ({
      id: s.id,
      userAgent: s.userAgent,
      ip: s.ip,
      createdAt: s.createdAt,
      current: s.id === currentSessionId || s.familyId === currentFamilyId,
    }));
  }

  /**
   * Revokes a session family belonging to another device.
   */
  async revokeSession(userId: string, sessionId: string) {
    if (!UUID_REGEX.test(sessionId)) {
      throw ApiError.notFound('Session not found');
    }

    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });

    if (!session || session.userId !== userId) {
      throw ApiError.notFound('Session not found');
    }

    const now = clock.now();
    await this.prisma.session.updateMany({
      where: {
        familyId: session.familyId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
        revokeReason: 'revoked_by_user',
      },
    });

    await emitSessionRevoked(userId, { onlyFamilyId: session.familyId });

    return { ok: true };
  }

  /**
   * Account deletion with anonymisation (A8, 03 "Lifecycle & deletion"). The user row stays so history keeps its
   * foreign keys; everything personal goes. One transaction; the stored objects are deleted after the commit.
   * Order of the refusals: wrong password (401) before "you own an organisation" (409), so ownership never leaks.
   */
  async deleteAccount(userId: string, data: DeleteAccountRequest) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt !== null) {
      throw ApiError.unauthenticated('User not found');
    }
    // Same counter and 15-minute lock as login (V16): a stolen session cannot guess the password here either.
    const now = clock.now();
    await verifyUserPasswordWithLockout(this.prisma, user, data.password, now, {
      invalidMessage: 'Invalid password',
      alertLimiter: this.alertLimiter,
    });

    type Doomed = {
      orgId: string;
      role: MembershipRole;
      fileId: string;
      publicId: string;
      resourceType: 'image' | 'raw';
    };
    const doomed: Doomed[] = [];

    await this.prisma.$tx({ orgId: null, userId, role: null }, async (tx) => {
      // Serialises concurrent deletions: the loser finds the user already gone.
      const locked = await tx.$queryRaw<Array<{ deleted_at: Date | null }>>`
        SELECT deleted_at FROM users WHERE id = ${userId}::uuid FOR UPDATE
      `;
      if (!locked[0] || locked[0].deleted_at !== null) {
        throw ApiError.unauthenticated('User not found');
      }

      const memberships = await tx.membership.findMany({
        where: { userId },
        select: { id: true, orgId: true, role: true, status: true },
      });
      if (memberships.some((m) => m.role === 'landlord' && m.status === 'active')) {
        throw new ApiError(
          ErrorCode.LANDLORD_MUST_TRANSFER,
          'You own an organisation. Ask the platform admin to transfer or close it first',
        );
      }

      // Organisation rows need the org context: switch it inside this one transaction.
      for (const m of memberships) {
        await tx.$executeRaw`select set_config('app.org_id', ${m.orgId}, true),
                                    set_config('app.role', ${m.role}, true)`;

        const tenantLeases = await tx.leaseTenant.findMany({
          where: { orgId: m.orgId, membershipId: m.id },
          select: { leaseId: true },
        });
        // Sole tenant = no other tenant on the lease whose account still exists (deleted co-tenants don't count).
        const soleLeaseIds: string[] = [];
        for (const { leaseId } of tenantLeases) {
          const others = await tx.leaseTenant.count({
            where: {
              orgId: m.orgId,
              leaseId,
              membershipId: { not: m.id },
              membership: { user: { deletedAt: null } },
            },
          });
          if (others === 0) soleLeaseIds.push(leaseId);
        }

        const docs = await tx.document.findMany({
          where: {
            orgId: m.orgId,
            OR: [
              { uploadedBy: userId },
              { leaseId: { in: soleLeaseIds }, kind: { in: ['nid_front', 'nid_back'] } },
            ],
          },
          select: { id: true, fileId: true, file: { select: { publicId: true, resourceType: true } } },
        });
        if (docs.length > 0) {
          await tx.document.deleteMany({ where: { orgId: m.orgId, id: { in: docs.map((d) => d.id) } } });
          await tx.file.updateMany({
            where: { orgId: m.orgId, id: { in: docs.map((d) => d.fileId) } },
            data: { deletedAt: now },
          });
          for (const d of docs) {
            doomed.push({
              orgId: m.orgId,
              role: m.role,
              fileId: d.fileId,
              publicId: d.file.publicId,
              resourceType: d.file.resourceType === 'image' ? 'image' : 'raw',
            });
          }
        }

        await tx.caretakerBuilding.deleteMany({ where: { orgId: m.orgId, membershipId: m.id } });
        await tx.membership.update({ where: { id: m.id }, data: { status: 'removed' } });
      }
      await tx.$executeRaw`select set_config('app.org_id', '', true), set_config('app.role', '', true)`;

      await tx.session.deleteMany({ where: { userId } });
      await tx.oauthAccount.deleteMany({ where: { userId } });
      await tx.pushSubscription.deleteMany({ where: { userId } });
      await tx.notificationPreference.deleteMany({ where: { userId } });
      await tx.authToken.deleteMany({ where: { userId } });

      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted+${userId}@invalid`,
          fullName: `Former user #${userId.slice(0, 8)}`,
          phone: null,
          passwordHash: null,
          deletedAt: now,
        },
      });
    });

    // After the commit: stored objects. A failure keeps the tombstoned files row (deleted_at set) so the
    // retention job retries the object delete.
    for (const d of doomed) {
      try {
        await storage.delete(d.publicId, d.resourceType);
        await this.prisma.$tx({ orgId: d.orgId, userId, role: d.role }, async (tx) => {
          await tx.file.deleteMany({ where: { id: d.fileId, orgId: d.orgId } });
        });
      } catch (err: unknown) {
        this.logger.warn(
          { err, fileId: d.fileId },
          'Account deletion: stored object delete failed; retention retries',
        );
      }
    }

    // The account is already gone: a socket failure is logged and the response stays 200 (cookies cleared).
    try {
      await emitSessionRevoked(userId);
    } catch (err: unknown) {
      this.logger.warn({ err, userId }, 'Account deletion: revoking live sockets failed after commit');
    }
    return { deleted: true as const };
  }
}
