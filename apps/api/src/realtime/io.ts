import type http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { z } from 'zod';
import { uuidSchema } from '@bm/shared/api/common';
import type { Db } from '../config/db';
import type { Env } from '../config/env';
import type { Redis } from '../config/redis';
import type { Logger } from 'pino';
import { verifyAccessToken } from '../lib/tokens';
import { COOKIE_ACCESS_NAME } from '../lib/cookies';
import { setRealtimeServer } from './emit';

export interface RealtimeDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
  logger: Logger;
}

function parseCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]!) : undefined;
}

type RoomAck = (res: { ok: boolean; error?: string }) => void;

const roomPayloadSchema = z.object({
  type: z.enum(['building', 'request']),
  id: uuidSchema,
});

async function joinStaffOrgRooms(
  prisma: Db,
  socket: {
    join: (room: string) => Promise<void> | void;
    leave: (room: string) => Promise<void> | void;
  },
  userId: string,
  logger: Logger,
): Promise<void> {
  try {
    const fetchActiveStaffOrgIds = async (): Promise<Set<string> | null> => {
      const memberships = await prisma.$tx({ orgId: null, userId, role: null }, (tx) =>
        tx.membership.findMany({
          where: {
            userId,
            status: 'active',
            role: { in: ['landlord', 'caretaker'] },
          },
          select: { orgId: true, role: true },
        }),
      );
      if (!Array.isArray(memberships)) return null;

      const orgIds = new Set<string>();
      for (const m of memberships) {
        if (m.role === 'landlord' || m.role === 'caretaker') {
          orgIds.add(m.orgId);
        }
      }
      return orgIds;
    };

    const orgIds = await fetchActiveStaffOrgIds();
    if (!orgIds || orgIds.size === 0) return;

    for (const orgId of orgIds) {
      await socket.join(`org:${orgId}`);
    }

    // Re-check active memberships after joining to close any concurrent removal window
    const stillActiveOrgIds = await fetchActiveStaffOrgIds();
    if (!stillActiveOrgIds) return;
    for (const orgId of orgIds) {
      if (!stillActiveOrgIds.has(orgId)) {
        await socket.leave(`org:${orgId}`);
      }
    }
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to join staff org rooms on socket connect');
  }
}

async function canJoinRoom(
  prisma: Db,
  userId: string,
  type: 'building' | 'request',
  id: string,
): Promise<boolean> {
  const memberships = await prisma.$tx({ orgId: null, userId, role: null }, (tx) =>
    tx.membership.findMany({
      where: { userId, status: 'active' },
      select: { id: true, orgId: true, role: true },
    }),
  );

  for (const m of memberships) {
    const allowed = await prisma.$tx({ orgId: m.orgId, userId, role: m.role }, async (tx) => {
      if (type === 'building') {
        if (m.role === 'landlord') {
          const building = await tx.building.findFirst({
            where: { id, orgId: m.orgId },
            select: { id: true },
          });
          return Boolean(building);
        }
        if (m.role === 'caretaker') {
          const assignment = await tx.caretakerBuilding.findFirst({
            where: { orgId: m.orgId, membershipId: m.id, buildingId: id },
            select: { buildingId: true },
          });
          return Boolean(assignment);
        }
        if (m.role === 'tenant') {
          const leaseTenant = await tx.leaseTenant.findFirst({
            where: {
              orgId: m.orgId,
              membershipId: m.id,
              lease: {
                unit: { buildingId: id },
                status: { in: ['active', 'notice'] },
              },
            },
            select: { leaseId: true },
          });
          return Boolean(leaseTenant);
        }
        return false;
      }

      const request = await tx.maintenanceRequest.findFirst({
        where: { id, orgId: m.orgId },
        select: { id: true, buildingId: true, leaseId: true },
      });
      if (!request) return false;

      if (m.role === 'landlord') {
        return true;
      }
      if (m.role === 'caretaker') {
        const assignment = await tx.caretakerBuilding.findFirst({
          where: { orgId: m.orgId, membershipId: m.id, buildingId: request.buildingId },
          select: { buildingId: true },
        });
        return Boolean(assignment);
      }
      if (m.role === 'tenant') {
        const leaseTenant = await tx.leaseTenant.findFirst({
          where: { orgId: m.orgId, membershipId: m.id, leaseId: request.leaseId },
          select: { leaseId: true },
        });
        return Boolean(leaseTenant);
      }
      return false;
    });

    if (allowed) return true;
  }

  return false;
}

/**
 * Attaches Socket.io to an HTTP server with Redis adapter and handshake auth.
 */
export async function attachRealtime(server: http.Server, deps: RealtimeDeps) {
  const io = new SocketIOServer(server, {
    cors: {
      origin: deps.env.APP_URL,
      credentials: true,
    },
  });

  const pubClient = deps.redis.duplicate();
  const subClient = deps.redis.duplicate();
  io.adapter(createAdapter(pubClient, subClient));

  // Handshake authentication reading bm_at cookie
  io.use(async (socket, next) => {
    try {
      const cookieHeader = socket.handshake.headers.cookie;
      const token = parseCookie(cookieHeader, COOKIE_ACCESS_NAME);

      if (!token) {
        return next(new Error('Authentication cookie missing'));
      }

      const payload = await verifyAccessToken(token, deps.env.JWT_SECRET);
      if (!payload) {
        return next(new Error('Invalid or expired authentication token'));
      }

      const session = await deps.prisma.session.findUnique({
        where: { id: payload.sid },
      });

      if (!session || session.revokedAt !== null) {
        return next(new Error('Session revoked'));
      }

      socket.data.familyId = session.familyId;
      socket.data.userId = payload.sub;
      socket.data.sessionId = payload.sid;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error(String(err)));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId as string | undefined;
    if (!userId) return;

    void socket.join(`user:${userId}`);
    const familyId = socket.data.familyId as string | undefined;
    if (familyId) {
      void socket.join(`family:${familyId}`);
    }
    void joinStaffOrgRooms(deps.prisma, socket, userId, deps.logger);

    socket.on('room:join', async (payload: unknown, ack?: RoomAck) => {
      const parsed = roomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Invalid room payload' });
        return;
      }

      try {
        const allowed = await canJoinRoom(deps.prisma, userId, parsed.data.type, parsed.data.id);
        if (!allowed) {
          if (typeof ack === 'function') ack({ ok: false, error: 'Forbidden' });
          return;
        }
        await socket.join(`${parsed.data.type}:${parsed.data.id}`);
        if (typeof ack === 'function') ack({ ok: true });
      } catch (err) {
        deps.logger?.warn({ err, userId, room: parsed.data }, 'room:join failed');
        if (typeof ack === 'function') ack({ ok: false, error: 'Failed to join room' });
      }
    });

    socket.on('room:leave', async (payload: unknown, ack?: RoomAck) => {
      const parsed = roomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Invalid room payload' });
        return;
      }

      try {
        await socket.leave(`${parsed.data.type}:${parsed.data.id}`);
        if (typeof ack === 'function') ack({ ok: true });
      } catch (err) {
        deps.logger?.warn({ err, userId, room: parsed.data }, 'room:leave failed');
        if (typeof ack === 'function') ack({ ok: false, error: 'Failed to leave room' });
      }
    });
  });

  setRealtimeServer(io);

  return {
    io,
    close: async () => {
      setRealtimeServer(null);
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await Promise.allSettled([pubClient.quit(), subClient.quit()]);
    },
  };
}
