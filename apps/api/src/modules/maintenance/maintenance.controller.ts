import type { NextFunction, Request, Response } from 'express';
import { getValidated } from '../../middleware/validate';
import type {
  AssignMaintenanceInput,
  CreateMaintenanceRequestInput,
  ListMaintenanceQuery,
  MaintenanceCommentInput,
  MaintenanceStatusChangeInput,
} from '@bm/shared/api/maintenance';
import type { MaintenanceContext, MaintenanceService } from './maintenance.service';

export class MaintenanceController {
  constructor(private readonly service: MaintenanceService) {}

  private getContext(req: Request): MaintenanceContext {
    return {
      orgId: req.org!.id,
      userId: req.user!.id,
      role: req.org!.role,
      membershipId: req.org!.membershipId,
      isAdmin: req.user!.isPlatformAdmin,
    };
  }

  createRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = getValidated<CreateMaintenanceRequestInput>(res, 'body');
      const data = await this.service.createRequest(this.getContext(req), body);
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  };

  listRequests = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = getValidated<ListMaintenanceQuery>(res, 'query');
      const result = await this.service.listRequests(this.getContext(req), query);
      res.json({
        data: result.items,
        page: {
          nextCursor: result.nextCursor,
        },
      });
    } catch (err) {
      next(err);
    }
  };

  getRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = getValidated<{ id: string }>(res, 'params');
      const data = await this.service.getRequest(this.getContext(req), id);
      res.json({ data });
    } catch (err) {
      next(err);
    }
  };

  assignRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = getValidated<{ id: string }>(res, 'params');
      const body = getValidated<AssignMaintenanceInput>(res, 'body');
      const data = await this.service.assignRequest(this.getContext(req), id, body);
      res.json({ data });
    } catch (err) {
      next(err);
    }
  };

  changeStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = getValidated<{ id: string }>(res, 'params');
      const body = getValidated<MaintenanceStatusChangeInput>(res, 'body');
      const data = await this.service.changeStatus(this.getContext(req), id, body);
      res.json({ data });
    } catch (err) {
      next(err);
    }
  };

  addComment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = getValidated<{ id: string }>(res, 'params');
      const body = getValidated<MaintenanceCommentInput>(res, 'body');
      const data = await this.service.addComment(this.getContext(req), id, body);
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  };
}
