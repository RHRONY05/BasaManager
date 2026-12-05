import { describe, it, expect, vi, beforeEach } from 'vitest';
import { autoCloseRequestsJob, runAutoCloseRequests } from './autoCloseRequests.js';
import type { JobContext } from './index.js';

const NOW = new Date('2026-06-10T19:00:00.000Z'); // 2026-06-11 01:00 Asia/Dhaka
const DAY = 24 * 60 * 60 * 1000;

describe('autoCloseRequests', () => {
  const mockTx = {
    maintenanceRequest: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    maintenanceEvent: {
      create: vi.fn(),
    },
    outboxMessage: {
      createMany: vi.fn(),
    },
    jobRun: {
      create: vi.fn(),
    },
    $queryRaw: vi.fn(),
  };

  const lockStore = new Map<string, string>();

  const mockRedis = {
    set: vi.fn(
      async (key: string, value: string, _mode: 'PX', _ttl: number, nx: 'NX'): Promise<'OK' | null> => {
        if (nx === 'NX' && lockStore.has(key)) {
          return null;
        }
        lockStore.set(key, value);
        return 'OK';
      },
    ),
    eval: vi.fn(async (_script: string, _numKeys: number, ...args: string[]): Promise<number> => {
      const [key, token] = args;
      if (key && lockStore.get(key) === token) {
        lockStore.delete(key);
        return 1;
      }
      return 0;
    }),
  };

  const mockLogger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };

  const createCtx = (now = () => NOW): JobContext => ({
    prisma: {
      $tx: vi.fn().mockImplementation((_ctx, fn) => fn(mockTx)),
    } as unknown as JobContext['prisma'],
    redis: mockRedis as unknown as JobContext['redis'],
    logger: mockLogger as unknown as JobContext['logger'],
    now,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    lockStore.clear();
    mockTx.$queryRaw.mockResolvedValue([{ id: 'req-1' }]);
    mockTx.maintenanceEvent.create.mockResolvedValue({ id: 'evt-1' });
  });

  const resolvedRequest = (id: string, resolvedAt: Date) => ({
    id,
    orgId: 'org-1',
    buildingId: 'bldg-1',
    leaseId: 'lease-1',
    createdBy: 'user-tenant',
    title: 'Leaking tap',
    status: 'resolved',
    resolvedAt,
    org: { status: 'active' },
    unit: { label: '1A' },
    lease: { tenants: [{ membership: { status: 'active', userId: 'user-tenant' } }] },
  });

  it('#41: emits maintenance:updated to the request, landlord and building-staff rooms after closing', async () => {
    const emitted: Array<{ rooms: string[]; event: string; data: unknown }> = [];
    const emitter = {
      to: (rooms: string | string[]) => ({
        emit: (event: string, data: unknown) => emitted.push({ rooms: [rooms].flat(), event, data }),
      }),
    };
    mockTx.maintenanceRequest.findMany.mockResolvedValue([
      { id: 'req-1', orgId: 'org-1' },
      { id: 'req-recent', orgId: 'org-1' },
    ]);
    mockTx.maintenanceRequest.findFirst
      .mockResolvedValueOnce(resolvedRequest('req-1', new Date(NOW.getTime() - 8 * DAY)))
      .mockResolvedValueOnce(resolvedRequest('req-recent', new Date(NOW.getTime() - 2 * DAY)));

    const stats = await runAutoCloseRequests(createCtx(), { emitter });

    expect(stats.closed).toBe(1);
    const data = { requestId: 'req-1', status: 'closed', eventId: 'evt-1' };
    // #46: ONE emit to all three rooms, so a socket in two of them gets the event once
    expect(emitted).toEqual([
      {
        rooms: ['request:req-1', 'org:org-1:landlord', 'building:bldg-1:staff'],
        event: 'maintenance:updated',
        data,
      },
    ]);
  });

  it('#41: a failing emitter never fails the job', async () => {
    const emitter = {
      to: () => ({
        emit: () => {
          throw new Error('redis down');
        },
      }),
    };
    mockTx.maintenanceRequest.findMany.mockResolvedValue([{ id: 'req-1', orgId: 'org-1' }]);
    mockTx.maintenanceRequest.findFirst.mockResolvedValueOnce(
      resolvedRequest('req-1', new Date(NOW.getTime() - 8 * DAY)),
    );

    const stats = await runAutoCloseRequests(createCtx(), { emitter });
    expect(stats).toEqual({ evaluated: 1, closed: 1, failed: 0 });
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('has expected schedule and ttl', () => {
    expect(autoCloseRequestsJob.name).toBe('autoCloseRequests');
    expect(autoCloseRequestsJob.schedule).toBe('0 1 * * *');
    expect(autoCloseRequestsJob.ttlMs).toBe(120_000);
  });

  it('closes resolved requests older than 7 days, writes status event and outbox, and logs jobRun', async () => {
    const resolvedAt = new Date(NOW.getTime() - 7 * DAY);
    mockTx.maintenanceRequest.findMany.mockResolvedValue([{ id: 'req-1', orgId: 'org-1' }]);
    mockTx.maintenanceRequest.findFirst.mockResolvedValue({
      id: 'req-1',
      orgId: 'org-1',
      buildingId: 'bldg-1',
      leaseId: 'lease-1',
      createdBy: 'user-tenant',
      title: 'Leaking tap',
      status: 'resolved',
      resolvedAt,
      org: { status: 'active' },
      unit: { label: '1A' },
      lease: {
        tenants: [{ membership: { status: 'active', userId: 'user-tenant' } }],
      },
    });

    const stats = await runAutoCloseRequests(createCtx());

    expect(stats).toEqual({ evaluated: 1, closed: 1, failed: 0 });
    expect(mockTx.maintenanceRequest.update).toHaveBeenCalledWith({
      where: { id: 'req-1' },
      data: {
        status: 'closed',
        closedAt: NOW,
        updatedAt: NOW,
      },
    });
    expect(mockTx.maintenanceEvent.create).toHaveBeenCalledWith({
      select: { id: true },
      data: {
        orgId: 'org-1',
        requestId: 'req-1',
        actorId: 'user-tenant',
        kind: 'status',
        fromStatus: 'resolved',
        toStatus: 'closed',
        body: 'Closed automatically after 7 days',
        createdAt: NOW,
      },
    });
    expect(mockTx.outboxMessage.createMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: 'org-1',
          type: 'maintenance.updated',
          payload: expect.objectContaining({
            requestId: 'req-1',
            status: 'closed',
            recipientUserIds: ['user-tenant'],
          }),
        },
      ],
    });
    expect(mockTx.jobRun.create).toHaveBeenCalledWith({
      data: {
        job: 'autoCloseRequests',
        status: 'ok',
        details: { evaluated: 1, closed: 1, failed: 0 },
      },
    });
  });

  it('skips suspended orgs and requests not yet past 7 days (idempotent on already-closed)', async () => {
    mockTx.maintenanceRequest.findMany.mockResolvedValue([
      { id: 'req-suspended', orgId: 'org-susp' },
      { id: 'req-recent', orgId: 'org-1' },
      { id: 'req-already-closed', orgId: 'org-1' },
    ]);
    mockTx.maintenanceRequest.findFirst
      .mockResolvedValueOnce({
        id: 'req-suspended',
        orgId: 'org-susp',
        status: 'resolved',
        resolvedAt: new Date(NOW.getTime() - 10 * DAY),
        org: { status: 'suspended' },
      })
      .mockResolvedValueOnce({
        id: 'req-recent',
        orgId: 'org-1',
        status: 'resolved',
        resolvedAt: new Date(NOW.getTime() - 6 * DAY),
        org: { status: 'active' },
      })
      .mockResolvedValueOnce({
        id: 'req-already-closed',
        orgId: 'org-1',
        status: 'closed',
        resolvedAt: new Date(NOW.getTime() - 10 * DAY),
        org: { status: 'active' },
      });

    const stats = await runAutoCloseRequests(createCtx());

    expect(stats).toEqual({ evaluated: 3, closed: 0, failed: 0 });
    expect(mockTx.maintenanceRequest.update).not.toHaveBeenCalled();
    expect(mockTx.maintenanceEvent.create).not.toHaveBeenCalled();
    expect(mockTx.outboxMessage.createMany).not.toHaveBeenCalled();
  });

  it('records failed job_run status and details.failed when a request errors', async () => {
    const resolvedAt = new Date(NOW.getTime() - 7 * DAY);
    mockTx.maintenanceRequest.findMany.mockResolvedValue([
      { id: 'req-fail', orgId: 'org-1' },
      { id: 'req-ok', orgId: 'org-1' },
    ]);
    mockTx.maintenanceRequest.findFirst
      .mockRejectedValueOnce(new Error('DB deadlock'))
      .mockResolvedValueOnce({
        id: 'req-ok',
        orgId: 'org-1',
        buildingId: 'bldg-1',
        leaseId: 'lease-1',
        createdBy: 'user-tenant',
        title: 'Leaking tap',
        status: 'resolved',
        resolvedAt,
        org: { status: 'active' },
        unit: { label: '1A' },
        lease: {
          tenants: [{ membership: { status: 'active', userId: 'user-tenant' } }],
        },
      });

    const stats = await runAutoCloseRequests(createCtx());

    expect(stats).toEqual({ evaluated: 2, closed: 1, failed: 1 });
    expect(mockLogger.error).toHaveBeenCalledOnce();
    expect(mockTx.jobRun.create).toHaveBeenCalledWith({
      data: {
        job: 'autoCloseRequests',
        status: 'failed',
        details: { evaluated: 2, closed: 1, failed: 1 },
      },
    });
  });

  it('acquires and releases Redis job lock when running autoCloseRequestsJob', async () => {
    mockTx.maintenanceRequest.findMany.mockResolvedValue([]);
    await autoCloseRequestsJob.run(createCtx());

    expect(mockRedis.set).toHaveBeenCalledWith(
      'lock:job:autoCloseRequests',
      expect.any(String),
      'PX',
      120_000,
      'NX',
    );
    const token = mockRedis.set.mock.calls[0]?.[1];
    expect(mockRedis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("del", KEYS[1])'),
      1,
      'lock:job:autoCloseRequests',
      token,
    );
    expect(lockStore.has('lock:job:autoCloseRequests')).toBe(false);
  });

  it('skips execution when Redis job lock is already held', async () => {
    lockStore.set('lock:job:autoCloseRequests', 'other-worker-token');
    await autoCloseRequestsJob.run(createCtx());

    expect(mockTx.maintenanceRequest.findMany).not.toHaveBeenCalled();
    expect(mockRedis.eval).not.toHaveBeenCalled();
    expect(lockStore.get('lock:job:autoCloseRequests')).toBe('other-worker-token');
  });
});
