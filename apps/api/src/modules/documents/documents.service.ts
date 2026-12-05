import type { Logger } from 'pino';
import type { CreateDocumentRequest, DocumentDto } from '@bm/shared/api/documents';
import type { DocumentKind } from '@bm/shared/enums';
import type { Db, TenantCtx, Tx } from '../../config/db';
import { storage } from '../../config/storage/index';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';

interface DocumentRowWithRelations {
  id: string;
  leaseId: string;
  kind: DocumentKind;
  fileId: string;
  createdAt: Date;
  file: { mime: string; sizeBytes: number };
  uploader: { id: string; fullName: string };
}

function toDocumentDto(row: DocumentRowWithRelations): DocumentDto {
  return {
    id: row.id,
    leaseId: row.leaseId,
    kind: row.kind,
    fileId: row.fileId,
    mime: row.file.mime,
    sizeBytes: row.file.sizeBytes,
    uploadedBy: {
      id: row.uploader.id,
      fullName: row.uploader.fullName,
    },
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Verifies that the lease exists in the org and is accessible to a landlord or one of its tenants.
 * Caretakers are unconditionally excluded (404).
 */
async function assertLeaseAccessibleForDocuments(
  tx: Tx,
  ctx: TenantCtx,
  membershipId: string,
  leaseId: string,
): Promise<{ id: string }> {
  const orgId = ctx.orgId;
  if (!orgId) {
    throw ApiError.notFound('Lease not found');
  }

  let lease: { id: string } | null = null;
  if (ctx.role === 'landlord') {
    lease = await tx.lease.findFirst({
      where: { id: leaseId, orgId },
      select: { id: true },
    });
  } else if (ctx.role === 'tenant') {
    lease = await tx.lease.findFirst({
      where: {
        id: leaseId,
        orgId,
        tenants: { some: { membershipId } },
      },
      select: { id: true },
    });
  }

  if (!lease) {
    throw ApiError.notFound('Lease not found');
  }

  return lease;
}

/**
 * Tenant documents service (D1-D3).
 * Caretakers are excluded in both service scope checks and Postgres RLS (`no_caretaker`).
 */
export class DocumentsService {
  constructor(
    private readonly prisma: Db,
    private readonly logger?: Logger,
  ) {}

  async listLeaseDocuments(ctx: TenantCtx, membershipId: string, leaseId: string): Promise<DocumentDto[]> {
    const orgId = ctx.orgId;
    if (!orgId || ctx.role === 'caretaker') {
      throw ApiError.notFound('Lease not found');
    }
    if (ctx.role !== 'landlord' && ctx.role !== 'tenant') {
      throw ApiError.notFound('Lease not found');
    }

    return this.prisma.$tx(ctx, async (tx) => {
      await assertLeaseAccessibleForDocuments(tx, ctx, membershipId, leaseId);

      const rows = await tx.document.findMany({
        where: {
          orgId,
          leaseId,
          file: { deletedAt: null },
        },
        include: {
          file: { select: { mime: true, sizeBytes: true } },
          uploader: { select: { id: true, fullName: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });

      return rows.map(toDocumentDto);
    });
  }

  async attachDocument(
    ctx: TenantCtx,
    membershipId: string,
    leaseId: string,
    input: CreateDocumentRequest,
  ): Promise<DocumentDto> {
    const orgId = ctx.orgId;
    if (!orgId || ctx.role === 'caretaker') {
      throw ApiError.notFound('Lease not found');
    }
    if (ctx.role !== 'landlord' && ctx.role !== 'tenant') {
      throw ApiError.notFound('Lease not found');
    }

    return this.prisma.$tx(ctx, async (tx) => {
      const lease = await assertLeaseAccessibleForDocuments(tx, ctx, membershipId, leaseId);

      // Lock the file row to serialize concurrent attach attempts (`[201, 409]` without deadlocks).
      const lockedFiles = await tx.$queryRaw<Array<{ id: string; kind: string; uploaded_by: string | null }>>`
        SELECT id, kind::text AS kind, uploaded_by
        FROM files
        WHERE id = ${input.fileId}::uuid
          AND org_id = ${orgId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      const file = lockedFiles[0];
      if (!file) {
        throw ApiError.notFound('File not found');
      }

      if (file.kind !== 'document') {
        throw ApiError.validation([{ path: 'fileId', message: 'File must have kind document' }]);
      }

      if (file.uploaded_by !== ctx.userId) {
        throw ApiError.notFound('File not found');
      }

      const existing = await tx.document.findFirst({
        where: { orgId, fileId: file.id },
        select: { id: true },
      });
      if (existing) {
        throw ApiError.conflict('File is already attached to a document');
      }

      const created = await tx.document.create({
        data: {
          orgId,
          leaseId: lease.id,
          kind: input.kind,
          fileId: file.id,
          uploadedBy: ctx.userId,
        },
        include: {
          file: { select: { mime: true, sizeBytes: true } },
          uploader: { select: { id: true, fullName: true } },
        },
      });

      return toDocumentDto(created);
    });
  }

  async deleteDocument(ctx: TenantCtx, membershipId: string, documentId: string): Promise<{ deleted: true }> {
    const orgId = ctx.orgId;
    if (!orgId || ctx.role === 'caretaker') {
      throw ApiError.notFound('Document not found');
    }
    if (ctx.role !== 'landlord' && ctx.role !== 'tenant') {
      throw ApiError.notFound('Document not found');
    }

    let deletedTarget:
      | {
          fileId: string;
          publicId: string;
          resourceType: 'image' | 'raw';
        }
      | undefined;

    await this.prisma.$tx(ctx, async (tx) => {
      const doc = await tx.document.findFirst({
        where: { id: documentId, orgId },
        select: {
          id: true,
          fileId: true,
          file: {
            select: {
              publicId: true,
              resourceType: true,
            },
          },
          lease: {
            select: {
              tenants: {
                where: { membershipId },
                select: { membershipId: true },
              },
            },
          },
        },
      });

      if (!doc) {
        throw ApiError.notFound('Document not found');
      }

      if (ctx.role === 'tenant') {
        if (doc.lease.tenants.length > 0) {
          throw ApiError.forbidden('Only landlords can delete documents');
        }
        throw ApiError.notFound('Document not found');
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM documents WHERE id = ${doc.id}::uuid AND org_id = ${orgId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        throw ApiError.notFound('Document not found');
      }

      const now = clock.now();
      await tx.document.delete({ where: { id: doc.id } });
      await tx.file.update({
        where: { id: doc.fileId },
        data: { deletedAt: now },
      });

      deletedTarget = {
        fileId: doc.fileId,
        publicId: doc.file.publicId,
        resourceType: doc.file.resourceType === 'image' ? 'image' : 'raw',
      };
    });

    const target = deletedTarget;
    if (target) {
      let storageDeleted = false;
      try {
        await storage.delete(target.publicId, target.resourceType);
        storageDeleted = true;
      } catch (err: unknown) {
        // Keep the tombstoned files row (deletedAt set, objectDeletedAt null) so retention retries storage delete.
        this.logger?.warn(
          { err, fileId: target.fileId, orgId },
          'Document storage object delete failed; queued for retention retry',
        );
      }
      if (storageDeleted) {
        try {
          await this.prisma.$tx(ctx, async (tx) => {
            await tx.file.deleteMany({
              where: { id: target.fileId, orgId },
            });
          });
        } catch (err: unknown) {
          this.logger?.warn(
            { err, fileId: target.fileId, orgId },
            'Document file row delete failed after storage delete; retention will clean up',
          );
        }
      }
    }

    return { deleted: true };
  }
}
