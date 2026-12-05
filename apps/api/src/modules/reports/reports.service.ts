import crypto from 'node:crypto';
import type { CreateStatementData, CreateStatementRequest } from '@bm/shared/api/reports';
import type { Db, TenantCtx, Tx } from '../../config/db';
import type { Env } from '../../config/env';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';

export type ReportsEnv = Pick<Env, 'APP_ENV' | 'STORAGE_DRIVER'>;

export class ReportsService {
  constructor(
    private readonly prisma: Db,
    private readonly env: ReportsEnv,
  ) {}

  async queueStatement(ctx: TenantCtx, body: CreateStatementRequest): Promise<CreateStatementData> {
    const orgId = ctx.orgId!;
    const fileId = crypto.randomUUID();
    const provider = this.env.STORAGE_DRIVER === 'cloudinary' ? 'cloudinary' : 'local';
    const publicId = `basamanager/${this.env.APP_ENV}/org/${orgId}/statement_pdf/${fileId}`;

    await this.prisma.$tx(ctx, async (tx: Tx) => {
      if ('buildingId' in body) {
        const building = await tx.building.findFirst({
          where: { id: body.buildingId, orgId },
          select: { id: true },
        });
        if (!building) {
          throw ApiError.notFound('Building not found');
        }
      } else {
        const lease = await tx.lease.findFirst({
          where: { id: body.leaseId, orgId },
          select: { id: true },
        });
        if (!lease) {
          throw ApiError.notFound('Lease not found');
        }
      }

      const payload =
        'buildingId' in body
          ? {
              fileId,
              kind: 'statement_pdf',
              buildingId: body.buildingId,
              month: body.month,
            }
          : {
              fileId,
              kind: 'statement_pdf',
              leaseId: body.leaseId,
              from: body.from,
              to: body.to,
            };

      await tx.file.create({
        data: {
          id: fileId,
          orgId,
          provider,
          publicId,
          resourceType: 'raw',
          format: 'pdf',
          mime: 'application/pdf',
          sizeBytes: 0,
          sha256: '',
          kind: 'statement_pdf',
          uploadedBy: ctx.userId,
        },
      });

      await tx.outboxMessage.createMany({
        data: [
          {
            orgId,
            type: 'pdf.render',
            payload,
            nextAttemptAt: clock.now(),
          },
        ],
      });
    });

    return { fileId };
  }
}
