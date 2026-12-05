import { z } from 'zod';
import { documentKindSchema } from '../enums';
import { dataEnvelope, uuidSchema } from './common';

export const documentUploaderSchema = z
  .object({
    id: uuidSchema,
    fullName: z.string(),
  })
  .meta({ id: 'DocumentUploader' });
export type DocumentUploader = z.infer<typeof documentUploaderSchema>;

export const documentDtoSchema = z
  .object({
    id: uuidSchema,
    leaseId: uuidSchema,
    kind: documentKindSchema,
    fileId: uuidSchema,
    mime: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    uploadedBy: documentUploaderSchema,
    createdAt: z.string(),
  })
  .meta({ id: 'DocumentDto' });
export type DocumentDto = z.infer<typeof documentDtoSchema>;

export const createDocumentRequestSchema = z
  .object({
    kind: documentKindSchema,
    fileId: uuidSchema,
  })
  .meta({ id: 'CreateDocumentRequest' });
export type CreateDocumentRequest = z.infer<typeof createDocumentRequestSchema>;

export const documentResponseSchema = dataEnvelope(documentDtoSchema).meta({
  id: 'DocumentResponse',
});
export type DocumentResponse = z.infer<typeof documentResponseSchema>;

export const documentsListResponseSchema = dataEnvelope(z.array(documentDtoSchema)).meta({
  id: 'DocumentsListResponse',
});
export type DocumentsListResponse = z.infer<typeof documentsListResponseSchema>;

export const deleteDocumentDataSchema = z
  .object({
    deleted: z.boolean(),
  })
  .meta({ id: 'DeleteDocumentData' });

export const deleteDocumentResponseSchema = dataEnvelope(deleteDocumentDataSchema).meta({
  id: 'DeleteDocumentResponse',
});
export type DeleteDocumentResponse = z.infer<typeof deleteDocumentResponseSchema>;
