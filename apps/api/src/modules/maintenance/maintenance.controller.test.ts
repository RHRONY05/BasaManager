import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { MaintenanceController } from './maintenance.controller';
import type { MaintenanceService } from './maintenance.service';
import { ApiError } from '../../lib/ApiError';

describe('MaintenanceController', () => {
  const mockService = {
    createRequest: vi.fn(),
    listRequests: vi.fn(),
    getRequest: vi.fn(),
    assignRequest: vi.fn(),
    changeStatus: vi.fn(),
    addComment: vi.fn(),
  } as unknown as MaintenanceService;

  const controller = new MaintenanceController(mockService);

  const mockRes = (validated: { body?: unknown; query?: unknown; params?: unknown } = {}) => {
    const res: Partial<Response> = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    res.locals = { validated };
    return res as Response;
  };

  const next: NextFunction = vi.fn();

  const req = {
    org: { id: 'org-1', role: 'tenant', membershipId: 'mem-1' },
    user: { id: 'user-1', isPlatformAdmin: false },
  } as unknown as Request;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('createRequest returns 201 with data envelope', async () => {
    const body = {
      leaseId: 'lease-1',
      category: 'plumbing',
      priority: 'normal',
      title: 'Leaking tap',
      description: 'Kitchen tap leaks',
      photoFileIds: [],
    };
    const res = mockRes({ body });
    vi.mocked(mockService.createRequest).mockResolvedValue({ id: 'req-1', status: 'open' } as never);

    await controller.createRequest(req, res, next);

    expect(mockService.createRequest).toHaveBeenCalledWith(
      { orgId: 'org-1', userId: 'user-1', role: 'tenant', membershipId: 'mem-1', isAdmin: false },
      body,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'req-1', status: 'open' } });
  });

  it('listRequests returns 200 with data array and page.nextCursor', async () => {
    const res = mockRes({ query: { limit: 10, status: 'open' } });
    vi.mocked(mockService.listRequests).mockResolvedValue({
      items: [{ id: 'req-1' }] as never,
      nextCursor: null,
    });

    await controller.listRequests(req, res, next);

    expect(res.json).toHaveBeenCalledWith({
      data: [{ id: 'req-1' }],
      page: { nextCursor: null },
    });
  });

  it('getRequest returns 200 with detail envelope', async () => {
    const res = mockRes({ params: { id: 'req-1' } });
    vi.mocked(mockService.getRequest).mockResolvedValue({
      id: 'req-1',
      allowedActions: ['comment'],
    } as never);

    await controller.getRequest(req, res, next);

    expect(mockService.getRequest).toHaveBeenCalledWith(expect.any(Object), 'req-1');
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'req-1', allowedActions: ['comment'] } });
  });

  it('assignRequest returns 200 with updated request envelope', async () => {
    const res = mockRes({ params: { id: 'req-1' }, body: { membershipId: 'mem-care' } });
    vi.mocked(mockService.assignRequest).mockResolvedValue({
      id: 'req-1',
      status: 'assigned',
    } as never);

    await controller.assignRequest(req, res, next);

    expect(mockService.assignRequest).toHaveBeenCalledWith(expect.any(Object), 'req-1', {
      membershipId: 'mem-care',
    });
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'req-1', status: 'assigned' } });
  });

  it('changeStatus returns 200 with updated request envelope', async () => {
    const res = mockRes({ params: { id: 'req-1' }, body: { to: 'in_progress', note: 'Starting work' } });
    vi.mocked(mockService.changeStatus).mockResolvedValue({
      id: 'req-1',
      status: 'in_progress',
    } as never);

    await controller.changeStatus(req, res, next);

    expect(mockService.changeStatus).toHaveBeenCalledWith(expect.any(Object), 'req-1', {
      to: 'in_progress',
      note: 'Starting work',
    });
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'req-1', status: 'in_progress' } });
  });

  it('addComment returns 201 with event envelope', async () => {
    const res = mockRes({ params: { id: 'req-1' }, body: { body: 'On my way' } });
    vi.mocked(mockService.addComment).mockResolvedValue({ id: 'evt-1', kind: 'comment' } as never);

    await controller.addComment(req, res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'evt-1', kind: 'comment' } });
  });

  it('forwards service errors to next across all handlers', async () => {
    const err = ApiError.notFound('Not found');
    const res = mockRes({ params: { id: 'req-1' }, body: {}, query: {} });

    for (const [fn, handler] of [
      [mockService.createRequest, controller.createRequest],
      [mockService.listRequests, controller.listRequests],
      [mockService.getRequest, controller.getRequest],
      [mockService.assignRequest, controller.assignRequest],
      [mockService.changeStatus, controller.changeStatus],
      [mockService.addComment, controller.addComment],
    ] as const) {
      vi.mocked(fn).mockRejectedValueOnce(err);
      await handler(req, res, next);
      expect(next).toHaveBeenCalledWith(err);
    }
  });
});
