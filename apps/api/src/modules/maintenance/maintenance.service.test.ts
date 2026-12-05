import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import type { Db } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import { MaintenanceService, type MaintenanceContext } from './maintenance.service';
import { emitMaintenanceUpdated } from '../../realtime/emit';

vi.mock('../../realtime/emit', () => ({
  emitMaintenanceUpdated: vi.fn(),
}));

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const BLDG_ID = '00000000-0000-4000-8000-000000000002';
const UNIT_ID = '00000000-0000-4000-8000-000000000003';
const LEASE_ID = '00000000-0000-4000-8000-000000000004';
const REQ_ID = '00000000-0000-4000-8000-000000000005';
const FILE_ID = '00000000-0000-4000-8000-000000000006';
const CARE_MEM_ID = '00000000-0000-4000-8000-000000000007';
const T0 = new Date('2026-06-01T10:00:00.000Z');

function makeDbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REQ_ID,
    orgId: ORG_ID,
    buildingId: BLDG_ID,
    unitId: UNIT_ID,
    leaseId: LEASE_ID,
    createdBy: 'user-tenant',
    category: 'plumbing',
    priority: 'normal',
    title: 'Kitchen tap leaks',
    description: 'Water drips all night',
    status: 'open',
    assignedTo: null,
    resolvedAt: null,
    closedAt: null,
    reopenCount: 0,
    createdAt: T0,
    updatedAt: T0,
    building: { name: 'Alpha' },
    unit: { label: 'A1' },
    creator: { id: 'user-tenant', fullName: 'Tenant One' },
    assignee: null,
    events: [],
    ...overrides,
  };
}

describe('MaintenanceService', () => {
  const mockTx = {
    leaseTenant: { findFirst: vi.fn(), findMany: vi.fn() },
    caretakerBuilding: { findFirst: vi.fn(), findMany: vi.fn() },
    membership: { findFirst: vi.fn() },
    file: { findMany: vi.fn() },
    maintenanceRequest: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    maintenanceEvent: {
      create: vi.fn(),
      findFirst: vi.fn(),
    },
    outboxMessage: {
      createMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
  };

  const mockPrisma = {
    $tx: vi.fn().mockImplementation((_ctx, fn) => fn(mockTx)),
  } as unknown as Db;

  const service = new MaintenanceService(mockPrisma);

  const tenantCtx: MaintenanceContext = {
    orgId: ORG_ID,
    userId: 'user-tenant',
    role: 'tenant',
    membershipId: 'mem-tenant',
  };
  const landlordCtx: MaintenanceContext = {
    orgId: ORG_ID,
    userId: 'user-landlord',
    role: 'landlord',
    membershipId: 'mem-landlord',
  };
  const caretakerCtx: MaintenanceContext = {
    orgId: ORG_ID,
    userId: 'user-caretaker',
    role: 'caretaker',
    membershipId: CARE_MEM_ID,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clock.set(T0);
  });

  afterEach(() => {
    clock.reset();
  });

  describe('createRequest', () => {
    it('forbids landlord and caretaker with 403 FORBIDDEN', async () => {
      for (const ctx of [landlordCtx, caretakerCtx]) {
        await expect(
          service.createRequest(ctx, {
            leaseId: LEASE_ID,
            category: 'plumbing',
            priority: 'normal',
            title: 'Tap leaks',
            description: 'Drips',
            photoFileIds: [],
          }),
        ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
    });

    it('throws 404 NOT_FOUND when lease is not owned/active for tenant', async () => {
      mockTx.leaseTenant.findFirst.mockResolvedValue(null);
      await expect(
        service.createRequest(tenantCtx, {
          leaseId: LEASE_ID,
          category: 'plumbing',
          priority: 'normal',
          title: 'Tap leaks',
          description: 'Drips',
          photoFileIds: [],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    });

    it('rejects missing/foreign/attached photos with 400 VALIDATION_FAILED', async () => {
      mockTx.leaseTenant.findFirst.mockResolvedValue({
        lease: { id: LEASE_ID, unitId: UNIT_ID, unit: { label: 'A1', buildingId: BLDG_ID } },
      });
      mockTx.$queryRaw.mockResolvedValue([{ id: FILE_ID }]);
      mockTx.file.findMany.mockResolvedValue([]);

      await expect(
        service.createRequest(tenantCtx, {
          leaseId: LEASE_ID,
          category: 'plumbing',
          priority: 'normal',
          title: 'Tap leaks',
          description: 'Drips',
          photoFileIds: [FILE_ID],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

      mockTx.file.findMany.mockResolvedValue([{ id: FILE_ID }]);
      mockTx.maintenanceEvent.findFirst.mockResolvedValue({ id: 'evt-old' });

      await expect(
        service.createRequest(tenantCtx, {
          leaseId: LEASE_ID,
          category: 'plumbing',
          priority: 'normal',
          title: 'Tap leaks',
          description: 'Drips',
          photoFileIds: [FILE_ID],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    });

    it('creates request, created+photo events, outbox message and emits realtime after commit', async () => {
      mockTx.leaseTenant.findFirst.mockResolvedValue({
        lease: { id: LEASE_ID, unitId: UNIT_ID, unit: { label: 'A1', buildingId: BLDG_ID } },
      });
      mockTx.$queryRaw.mockResolvedValue([{ id: FILE_ID }]);
      mockTx.file.findMany.mockResolvedValue([{ id: FILE_ID }]);
      mockTx.maintenanceEvent.findFirst.mockResolvedValue(null);
      mockTx.maintenanceRequest.create.mockResolvedValue({
        id: REQ_ID,
        buildingId: BLDG_ID,
        title: 'Tap leaks',
      });
      mockTx.maintenanceEvent.create
        .mockResolvedValueOnce({ id: 'evt-created' })
        .mockResolvedValueOnce({ id: 'evt-photo' });
      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ events: [{ fileId: FILE_ID }] }));

      const res = await service.createRequest(tenantCtx, {
        leaseId: LEASE_ID,
        category: 'plumbing',
        priority: 'normal',
        title: 'Tap leaks',
        description: 'Drips',
        photoFileIds: [FILE_ID],
      });

      expect(res.id).toBe(REQ_ID);
      expect(res.photoFileIds).toEqual([FILE_ID]);
      expect(mockTx.maintenanceEvent.create).toHaveBeenCalledTimes(2);
      expect(mockTx.outboxMessage.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            orgId: ORG_ID,
            type: 'maintenance.created',
            payload: expect.objectContaining({
              requestId: REQ_ID,
              title: 'Tap leaks',
              unitLabel: 'A1',
              link: `/l/maintenance?request=${REQ_ID}`,
            }),
          }),
        ],
      });
      expect(emitMaintenanceUpdated).toHaveBeenCalledWith({
        orgId: ORG_ID,
        requestId: REQ_ID,
        buildingId: BLDG_ID,
        status: 'open',
        eventId: 'evt-created',
      });
    });
  });

  describe('listRequests', () => {
    it('returns empty immediately if caretaker has no buildings or unassigned building filter', async () => {
      mockTx.caretakerBuilding.findMany.mockResolvedValue([]);
      expect(await service.listRequests(caretakerCtx)).toEqual({ items: [], nextCursor: null });

      mockTx.caretakerBuilding.findMany.mockResolvedValue([{ buildingId: BLDG_ID }]);
      expect(await service.listRequests(caretakerCtx, { buildingId: 'other-bldg' })).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it('returns empty when cursor is invalid or invisible, and paginates with nextCursor', async () => {
      expect(await service.listRequests(landlordCtx, { cursor: 'not-a-uuid' })).toEqual({
        items: [],
        nextCursor: null,
      });

      mockTx.maintenanceRequest.findFirst.mockResolvedValue(null);
      expect(await service.listRequests(landlordCtx, { cursor: REQ_ID })).toEqual({
        items: [],
        nextCursor: null,
      });

      const r1 = makeDbRow({ id: REQ_ID });
      const r2 = makeDbRow({ id: '00000000-0000-4000-8000-000000000099' });
      mockTx.maintenanceRequest.findMany.mockResolvedValue([r1, r2]);
      const page = await service.listRequests(landlordCtx, { limit: 1 });
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBe(REQ_ID);
    });

    it('applies active=true filter unless status is also specified', async () => {
      mockTx.maintenanceRequest.findMany.mockResolvedValue([]);

      await service.listRequests(landlordCtx, { active: true });
      expect(mockTx.maintenanceRequest.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: ['open', 'assigned', 'in_progress', 'resolved'] },
          }),
        }),
      );

      await service.listRequests(landlordCtx, { active: true, status: 'closed' });
      expect(mockTx.maintenanceRequest.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'closed',
          }),
        }),
      );
    });
  });

  describe('getRequest', () => {
    it('returns detail with events and allowedActions, or 404 if hidden', async () => {
      mockTx.maintenanceRequest.findFirst.mockResolvedValue(
        makeDbRow({
          status: 'resolved',
          resolvedAt: T0,
          events: [
            {
              id: 'evt-1',
              kind: 'created',
              fromStatus: null,
              toStatus: null,
              body: null,
              fileId: null,
              createdAt: T0,
              actor: { id: 'user-tenant', fullName: 'Tenant One' },
            },
          ],
        }),
      );
      mockTx.leaseTenant.findFirst.mockResolvedValue({ leaseId: LEASE_ID });

      const detail = await service.getRequest(tenantCtx, REQ_ID);
      expect(detail.allowedActions).toEqual(['close', 'reopen', 'comment']);
      expect(detail.canReopenUntil).toBe(new Date(T0.getTime() + 7 * 86_400_000).toISOString());

      mockTx.leaseTenant.findFirst.mockResolvedValue(null);
      await expect(service.getRequest(tenantCtx, REQ_ID)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });
  });

  describe('assignRequest', () => {
    it('validates role, status, target caretaker and updates + emits', async () => {
      await expect(
        service.assignRequest(tenantCtx, REQ_ID, { membershipId: CARE_MEM_ID }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      mockTx.$queryRaw.mockResolvedValue([{ id: REQ_ID }]);
      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ status: 'resolved' }));
      await expect(
        service.assignRequest(landlordCtx, REQ_ID, { membershipId: CARE_MEM_ID }),
      ).rejects.toMatchObject({ code: ErrorCode.INVALID_TRANSITION });

      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ status: 'open' }));
      mockTx.membership.findFirst.mockResolvedValue(null);
      await expect(
        service.assignRequest(landlordCtx, REQ_ID, { membershipId: CARE_MEM_ID }),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

      mockTx.membership.findFirst.mockResolvedValue({
        id: CARE_MEM_ID,
        user: { fullName: 'Caretaker Bob' },
      });
      mockTx.maintenanceRequest.update.mockResolvedValue(
        makeDbRow({
          status: 'assigned',
          assignedTo: CARE_MEM_ID,
          assignee: { id: CARE_MEM_ID, user: { fullName: 'Caretaker Bob' } },
        }),
      );
      mockTx.maintenanceEvent.create.mockResolvedValue({ id: 'evt-assign' });
      mockTx.leaseTenant.findMany.mockResolvedValue([{ membership: { userId: 'user-tenant' } }]);

      const assigned = await service.assignRequest(landlordCtx, REQ_ID, { membershipId: CARE_MEM_ID });
      expect(assigned.status).toBe('assigned');
      expect(assigned.assignee).toEqual({ membershipId: CARE_MEM_ID, fullName: 'Caretaker Bob' });
      expect(emitMaintenanceUpdated).toHaveBeenCalledWith({
        orgId: ORG_ID,
        requestId: REQ_ID,
        buildingId: BLDG_ID,
        status: 'assigned',
        eventId: 'evt-assign',
      });
    });
  });

  describe('changeStatus', () => {
    it('reopens with reopenCount++, clears resolvedAt, and rejects invalid transitions', async () => {
      mockTx.$queryRaw.mockResolvedValue([{ id: REQ_ID }]);
      mockTx.maintenanceRequest.findFirst.mockResolvedValue(
        makeDbRow({ status: 'resolved', resolvedAt: T0 }),
      );
      mockTx.leaseTenant.findFirst.mockResolvedValue({ leaseId: LEASE_ID });
      mockTx.maintenanceRequest.update.mockResolvedValue(
        makeDbRow({ status: 'open', resolvedAt: null, reopenCount: 1 }),
      );
      mockTx.maintenanceEvent.create.mockResolvedValue({ id: 'evt-reopen' });
      mockTx.membership.findFirst.mockResolvedValue({ userId: 'user-landlord' });

      const reopened = await service.changeStatus(tenantCtx, REQ_ID, {
        to: 'open',
        note: 'Still leaking',
      });
      expect(reopened.status).toBe('open');
      expect(reopened.reopenCount).toBe(1);
      expect(mockTx.maintenanceRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'open',
            resolvedAt: null,
            assignedTo: null,
            reopenCount: { increment: 1 },
          }),
        }),
      );

      mockTx.caretakerBuilding.findFirst.mockResolvedValue(null);
      await expect(service.changeStatus(caretakerCtx, REQ_ID, { to: 'in_progress' })).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);

      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ status: 'closed' }));
      await expect(service.changeStatus(tenantCtx, REQ_ID, { to: 'open' })).rejects.toBeInstanceOf(ApiError);
    });
  });

  describe('addComment', () => {
    it('rejects comments on closed requests with 409 and creates comments on open requests', async () => {
      mockTx.$queryRaw.mockResolvedValue([{ id: REQ_ID }]);
      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ status: 'closed' }));
      await expect(service.addComment(landlordCtx, REQ_ID, { body: 'Checking' })).rejects.toMatchObject({
        code: ErrorCode.INVALID_TRANSITION,
      });

      mockTx.maintenanceRequest.findFirst.mockResolvedValue(makeDbRow({ status: 'open' }));
      mockTx.maintenanceEvent.create.mockResolvedValue({
        id: 'evt-c1',
        kind: 'comment',
        fromStatus: null,
        toStatus: null,
        body: 'Checking',
        fileId: null,
        createdAt: T0,
        actor: { id: 'user-landlord', fullName: 'Landlord' },
      });
      mockTx.leaseTenant.findMany.mockResolvedValue([{ membership: { userId: 'user-tenant' } }]);

      const event = await service.addComment(landlordCtx, REQ_ID, { body: 'Checking' });
      expect(event.kind).toBe('comment');
      expect(event.body).toBe('Checking');
      expect(emitMaintenanceUpdated).toHaveBeenCalledWith({
        orgId: ORG_ID,
        requestId: REQ_ID,
        buildingId: BLDG_ID,
        status: 'open',
        eventId: 'evt-c1',
      });
    });
  });
});
