import type { Request, Response } from 'express';
import type { LandlordDashboardQuery } from '@bm/shared/api/dashboards';
import { getValidated } from '../../middleware/validate';
import type { DashboardsService } from './dashboards.service';

export class DashboardsController {
  constructor(private readonly dashboardsService: DashboardsService) {}

  getLandlordDashboard = async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<LandlordDashboardQuery>(res, 'query') ?? {};
    const data = await this.dashboardsService.getLandlordDashboard(req.tenantCtx!, query);
    res.status(200).json({ data });
  };

  getCaretakerDashboard = async (req: Request, res: Response): Promise<void> => {
    const data = await this.dashboardsService.getCaretakerDashboard(req.tenantCtx!, req.org!.membershipId);
    res.status(200).json({ data });
  };

  getTenantDashboard = async (req: Request, res: Response): Promise<void> => {
    const data = await this.dashboardsService.getTenantDashboard(req.tenantCtx!, req.org!.membershipId);
    res.status(200).json({ data });
  };
}
