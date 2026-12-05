import type { Request, Response } from 'express';
import type { CreateDocumentRequest } from '@bm/shared/api/documents';
import { getValidated } from '../../middleware/validate';
import type { DocumentsService } from './documents.service';

export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  listLeaseDocuments = async (req: Request, res: Response): Promise<void> => {
    const leaseId = String(req.params.id);
    const docs = await this.documentsService.listLeaseDocuments(
      req.tenantCtx!,
      req.org!.membershipId,
      leaseId,
    );
    res.status(200).json({ data: docs });
  };

  attachDocument = async (req: Request, res: Response): Promise<void> => {
    const leaseId = String(req.params.id);
    const body = getValidated<CreateDocumentRequest>(res, 'body') ?? req.body;
    const doc = await this.documentsService.attachDocument(
      req.tenantCtx!,
      req.org!.membershipId,
      leaseId,
      body,
    );
    res.status(201).json({ data: doc });
  };

  deleteDocument = async (req: Request, res: Response): Promise<void> => {
    const documentId = String(req.params.id);
    const result = await this.documentsService.deleteDocument(
      req.tenantCtx!,
      req.org!.membershipId,
      documentId,
    );
    res.status(200).json({ data: result });
  };
}
