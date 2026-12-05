import type { Request, Response } from 'express';
import type { CreateNoticeRequest, ListNoticesQuery, UpdateNoticeRequest } from '@bm/shared/api/notices';
import { getValidated } from '../../middleware/validate';
import type { NoticesService } from './notices.service';

export class NoticesController {
  constructor(private readonly noticesService: NoticesService) {}

  listNotices = async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<ListNoticesQuery>(res, 'query') ?? {};
    const result = await this.noticesService.listNotices(req.tenantCtx!, req.org!.membershipId, query);
    res.status(200).json({ data: result.items, page: { nextCursor: result.nextCursor } });
  };

  createNotice = async (req: Request, res: Response): Promise<void> => {
    const body = getValidated<CreateNoticeRequest>(res, 'body') ?? req.body;
    const notice = await this.noticesService.createNotice(req.tenantCtx!, req.org!.membershipId, body);
    res.status(201).json({ data: notice });
  };

  updateNotice = async (req: Request, res: Response): Promise<void> => {
    const noticeId = String(req.params.id);
    const body = getValidated<UpdateNoticeRequest>(res, 'body') ?? req.body;
    const notice = await this.noticesService.updateNotice(
      req.tenantCtx!,
      req.org!.membershipId,
      noticeId,
      body,
    );
    res.status(200).json({ data: notice });
  };

  deleteNotice = async (req: Request, res: Response): Promise<void> => {
    const noticeId = String(req.params.id);
    const result = await this.noticesService.deleteNotice(req.tenantCtx!, req.org!.membershipId, noticeId);
    res.status(200).json({ data: result });
  };
}
