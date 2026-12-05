import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const leaveOrgRooms = vi.hoisted(() => vi.fn());
vi.mock('../../realtime/emit', () => ({ leaveOrgRooms }));

import { AdminController } from './admin.controller';
import type { AdminService } from './admin.service';

function makeRes() {
  const res = { status: vi.fn(), json: vi.fn(), locals: {} } as unknown as Response;
  (res.status as unknown as ReturnType<typeof vi.fn>).mockReturnValue(res);
  return res;
}

describe('AdminController.suspendOrg', () => {
  it('review round 2: still answers 200 when the post-commit socket eviction throws', async () => {
    leaveOrgRooms.mockRejectedValueOnce(new Error('adapter timeout'));
    const service = { suspendOrg: vi.fn().mockResolvedValue({ id: 'org-1', status: 'suspended' }) };
    const controller = new AdminController(service as unknown as AdminService);
    const warn = vi.fn();
    const req = {
      params: { id: 'org-1' },
      body: { reason: 'abuse' },
      user: { id: 'admin-1' },
      log: { warn },
    } as unknown as Request;
    const res = makeRes();

    await controller.suspendOrg(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'org-1', status: 'suspended' } });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ orgId: 'org-1' }), expect.any(String));
  });
});
