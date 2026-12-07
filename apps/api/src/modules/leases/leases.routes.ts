import { Router } from 'express';
import { z } from 'zod';
import { idParam, uuidSchema } from '@bm/shared/api/common';
import {
  createLeaseSchema,
  endLeaseSchema,
  getActiveLeaseQuerySchema,
  giveNoticeSchema,
  listLeasesQuerySchema,
  recordDepositSchema,
  settlementPreviewQuerySchema,
} from '@bm/shared/api/leases';
import type { Logger } from 'pino';
import type { Db } from '../../config/db';
import type { Env } from '../../config/env';
import type { Redis } from '../../config/redis';
import { createRateLimiters } from '../../middleware/rateLimit';
import { validate } from '../../middleware/validate';
import { createRequireUser, requireVerifiedEmail } from '../../middleware/auth';
import { createRequireMembership, requireRole } from '../../middleware/org';
import { createMailLimiter } from '../../lib/mailLimiter';
import { LeasesService } from './leases.service';
import { LeasesController } from './leases.controller';
import { MoveOutService } from './moveout.service';

export interface LeasesRouteDeps {
  env: Env;
  prisma: Db;
  redis: Redis;
  logger?: Logger;
}

export function createLeasesRoutes(deps: LeasesRouteDeps): Router {
  const router = Router();
  const service = new LeasesService(deps.prisma, createMailLimiter(deps.redis));
  const moveOut = new MoveOutService(deps.prisma, deps.env, deps.logger);
  const controller = new LeasesController(service, moveOut);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  // List leases (L sees all, C sees assigned)
  router.get(
    '/',
    requireRole('landlord', 'caretaker'),
    validate({ query: listLeasesQuerySchema }),
    controller.listLeases,
  );

  // Create lease (L only)
  router.post(
    '/',
    requireRole('landlord'),
    requireVerifiedEmail,
    validate({ body: createLeaseSchema }),
    controller.createLease,
  );

  // Get active lease (T gets own active lease; L, C pass ?unitId=)
  router.get('/active', validate({ query: getActiveLeaseQuerySchema }), controller.getActiveLease);

  // Get lease detail (L, C, T)
  router.get('/:id', validate({ params: idParam }), controller.getLease);

  // Record deposit (L only)
  router.post(
    '/:id/deposit',
    requireRole('landlord'),
    validate({ params: idParam, body: recordDepositSchema }),
    controller.recordDeposit,
  );

  // Resend invite (L only)
  router.post(
    '/:id/resend-invite',
    requireRole('landlord'),
    requireVerifiedEmail,
    validate({ params: idParam }),
    controller.resendInvite,
  );

  // Move-out (V15). The services check the role after the lease lookup so another org's lease stays a 404.
  // Give notice (L, or a tenant of the lease)
  router.post('/:id/notice', validate({ params: idParam, body: giveNoticeSchema }), controller.giveNotice);

  // Rule 7 numbers for a move-out date (L only, writes nothing)
  router.get(
    '/:id/settlement-preview',
    validate({ params: idParam, query: settlementPreviewQuerySchema }),
    controller.previewSettlement,
  );

  // End the lease: final bill, settlement, deposit, PDF (L only)
  router.post('/:id/end', validate({ params: idParam, body: endLeaseSchema }), controller.endLease);

  // Cancel pending lease (L only)
  router.post(
    '/:id/cancel',
    requireRole('landlord'),
    validate({ params: idParam }),
    controller.cancelPendingLease,
  );

  return router;
}

export function createTenantsRoutes(deps: LeasesRouteDeps): Router {
  const router = Router();
  const service = new LeasesService(deps.prisma);
  const controller = new LeasesController(service);
  const rateLimiters = createRateLimiters(deps.redis);
  const requireUser = createRequireUser(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma);

  router.use(rateLimiters.generalLimiter);
  router.use(requireUser);
  router.use(requireMembership);

  // Get tenant history (L only)
  router.get(
    '/:membershipId/history',
    requireRole('landlord'),
    validate({ params: z.object({ membershipId: uuidSchema }) }),
    controller.getTenantHistory,
  );

  return router;
}
