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
import { rooms, setRealtimeServer, trackOrgRoom } from './emit';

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

/**
 * The server-only rooms a user's sockets belong to as staff: `org:<orgId>` for every active landlord/caretaker
 * membership, `org:<orgId>:landlord` for landlords and `building:<id>:staff` for each building a caretaker is
 * assigned to. Clients cannot `room:join` these; staff-scoped events (maintenance, bills, payments) go there.
 */
async function fetchStaffRooms(prisma: Db, userId: string): Promise<Map<string, string>> {
  const memberships = await prisma.$tx({ orgId: null, userId, role: null }, (tx) =>
    tx.membership.findMany({
      where: {
        userId,
        status: 'active',
        role: { in: ['landlord', 'caretaker'] },
        // A suspended organisation's members get no rooms: they only see the suspended screen.
        org: { status: 'active' },
      },
      select: { id: true, orgId: true, role: true },
    }),
  );

  const staffRooms = new Map<string, string>();
  for (const m of memberships) {
    // Plain `org:<id>`: every landlord and caretaker of the org sits in it, so only events safe for ALL of
    // them may ever be sent there (nothing is today). Building- or landlord-scoped events use the rooms below.
    if (m.role === 'landlord') {
      staffRooms.set(rooms.org(m.orgId), m.orgId);
      staffRooms.set(rooms.orgLandlord(m.orgId), m.orgId);
    } else if (m.role === 'caretaker') {
      staffRooms.set(rooms.org(m.orgId), m.orgId);
      const assignments = await prisma.$tx({ orgId: m.orgId, userId, role: 'caretaker' }, (tx) =>
        tx.caretakerBuilding.findMany({
          where: { orgId: m.orgId, membershipId: m.id },
          select: { buildingId: true },
        }),
      );
      for (const a of assignments) staffRooms.set(rooms.buildingStaff(a.buildingId), m.orgId);
    }
  }
  return staffRooms;
}

async function joinStaffRooms(
  prisma: Db,
  socket: {
    data: Record<string, unknown>;
    join: (room: string) => Promise<void> | void;
    leave: (room: string) => Promise<void> | void;
  },
  userId: string,
  logger: Logger,
): Promise<void> {
  try {
    const staffRooms = await fetchStaffRooms(prisma, userId);
    if (staffRooms.size === 0) return;

    for (const [room, orgId] of staffRooms) {
      trackOrgRoom(socket.data, orgId, room);
      await socket.join(room);
    }

    // Re-check after joining to close any concurrent removal/unassignment window
    const stillAllowed = await fetchStaffRooms(prisma, userId);
    for (const room of staffRooms.keys()) {
      if (!stillAllowed.has(room)) {
        await socket.leave(room);
      }
    }
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to join staff rooms on socket connect');
  }
}

/**
 * Issue #42: browsers always send `Origin` on a WebSocket upgrade / polling request, and a same-site page
 * (another subdomain) would otherwise ride the SameSite=Lax access cookie. Only the app's own origin may connect.
 * A request without `Origin` is a non-browser client (tests, curl, scripts): refused on staging and prod (no
 * smoke test, k6 script or workflow opens a socket without one; the e2e specs use real browsers), allowed
 * on dev and test, where it still has to pass cookie auth.
 */
export function isAllowedSocketOrigin(
  origin: string | undefined,
  appUrl: string,
  appEnv: Env['APP_ENV'] = 'dev',
): boolean {
  if (origin === undefined || origin === '') return appEnv !== 'staging' && appEnv !== 'prod';
  try {
    return new URL(origin).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
}

async function canJoinRoom(
  prisma: Db,
  userId: string,
  type: 'building' | 'request',
  id: string,
): Promise<string | null> {
  const memberships = await prisma.$tx({ orgId: null, userId, role: null }, (tx) =>
    tx.membership.findMany({
      // A suspended organisation's rooms are closed to all its members.
      where: { userId, status: 'active', org: { status: 'active' } },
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

    if (allowed) return m.orgId;
  }

  return null;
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
    allowRequest: (req, callback) => {
      const allowed = isAllowedSocketOrigin(req.headers.origin, deps.env.APP_URL, deps.env.APP_ENV);
      callback(allowed ? null : 'Origin not allowed', allowed);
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

    void socket.join(rooms.user(userId));
    const familyId = socket.data.familyId as string | undefined;
    if (familyId) {
      void socket.join(`family:${familyId}`);
    }
    void joinStaffRooms(deps.prisma, socket, userId, deps.logger);

    socket.on('room:join', async (payload: unknown, ack?: RoomAck) => {
      const parsed = roomPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Invalid room payload' });
        return;
      }

      try {
        const roomOrgId = await canJoinRoom(deps.prisma, userId, parsed.data.type, parsed.data.id);
        if (!roomOrgId) {
          if (typeof ack === 'function') ack({ ok: false, error: 'Forbidden' });
          return;
        }
        trackOrgRoom(socket.data, roomOrgId, `${parsed.data.type}:${parsed.data.id}`);
        const room = `${parsed.data.type}:${parsed.data.id}`;
        await socket.join(room);
        // Re-check after joining: a suspension that committed between the check and the join would otherwise leave
        // this socket in the room until it reconnects.
        const stillAllowed = await canJoinRoom(deps.prisma, userId, parsed.data.type, parsed.data.id);
        if (!stillAllowed) {
          await socket.leave(room);
          if (typeof ack === 'function') ack({ ok: false, error: 'Forbidden' });
          return;
        }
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
