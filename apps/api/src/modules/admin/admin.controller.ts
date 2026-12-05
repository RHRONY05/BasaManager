import type { Request, Response } from 'express';
import type { AdminOrgsQuery, ReactivateOrgRequest, SuspendOrgRequest } from '@bm/shared/api/admin';
import { leaveOrgRooms } from '../../realtime/emit';
import { getValidated } from '../../middleware/validate';
import type { AdminService } from './admin.service';

export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  listOrgs = async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<AdminOrgsQuery>(res, 'query') ?? { limit: 25 };
    const result = await this.adminService.listOrgs(req.user!.id, query);
    res.status(200).json({ data: result.items, page: { nextCursor: result.nextCursor } });
  };

  suspendOrg = async (req: Request, res: Response): Promise<void> => {
    const orgId = String(req.params.id);
    const body = getValidated<SuspendOrgRequest>(res, 'body') ?? req.body;
    const data = await this.adminService.suspendOrg(req.user!.id, orgId, body);
    // After commit: members' open sockets drop the org's realtime rooms (they only see the suspended screen).
    // Best-effort: the suspension is already committed and rejoin is refused by the status filters, so a failing
    // eviction (e.g. a Redis adapter node timing out) must not turn into a 500.
    try {
      await leaveOrgRooms(orgId);
    } catch (err) {
      req.log.warn({ orgId, err }, 'leaveOrgRooms failed after suspend');
    }
    res.status(200).json({ data });
  };

  reactivateOrg = async (req: Request, res: Response): Promise<void> => {
    const orgId = String(req.params.id);
    const body = getValidated<ReactivateOrgRequest>(res, 'body') ?? req.body ?? {};
    const data = await this.adminService.reactivateOrg(req.user!.id, orgId, body.reason);
    res.status(200).json({ data });
  };

  getHealth = async (req: Request, res: Response): Promise<void> => {
    const data = await this.adminService.getHealth(req.user!.id);
    res.status(200).json({ data });
  };
}
