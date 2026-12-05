import { Router } from 'express';
import type { Logger } from 'pino';
import { idParam } from '@bm/shared/api/common';
import { createDocumentRequestSchema } from '@bm/shared/api/documents';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRequireUser } from '../../middleware/auth';
import { createRequireMembership } from '../../middleware/org';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

export interface DocumentsRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
  logger?: Logger;
}

export function createDocumentsRoutes(deps: DocumentsRouteDeps): {
  leaseDocumentsRouter: Router;
  documentsRouter: Router;
} {
  const service = new DocumentsService(deps.prisma, deps.logger);
  const controller = new DocumentsController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  const leaseDocumentsRouter = Router();
  leaseDocumentsRouter.use(rateLimiters.generalLimiter);
  leaseDocumentsRouter.use(requireUser);
  leaseDocumentsRouter.use(requireMembership);

  leaseDocumentsRouter.get('/:id/documents', validate({ params: idParam }), controller.listLeaseDocuments);
  leaseDocumentsRouter.post(
    '/:id/documents',
    validate({ params: idParam, body: createDocumentRequestSchema }),
    controller.attachDocument,
  );

  const documentsRouter = Router();
  documentsRouter.use(rateLimiters.generalLimiter);
  documentsRouter.use(requireUser);
  documentsRouter.use(requireMembership);

  // Caretakers/other-tenants get 404 and own-lease tenants get 403 inside DocumentsService.
  documentsRouter.delete('/:id', validate({ params: idParam }), controller.deleteDocument);

  return { leaseDocumentsRouter, documentsRouter };
}
