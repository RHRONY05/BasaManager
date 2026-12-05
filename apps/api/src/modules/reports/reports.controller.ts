import type { Request, Response } from 'express';
import type { CreateStatementRequest } from '@bm/shared/api/reports';
import { getValidated } from '../../middleware/validate';
import type { ReportsService } from './reports.service';

export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  createStatement = async (req: Request, res: Response): Promise<void> => {
    const body = getValidated<CreateStatementRequest>(res, 'body') ?? req.body;
    const data = await this.reportsService.queueStatement(req.tenantCtx!, body);
    res.status(202).json({ data });
  };
}
