import { z } from 'zod';
import { fileKindSchema } from '../enums';
import { dataEnvelope } from './common';

export const fileParamsSchema = z.object({
  id: z.string().uuid(),
});
export type FileParams = z.infer<typeof fileParamsSchema>;

export const signedUrlQuerySchema = z.object({
  variant: z.enum(['thumb', 'original']).optional(),
});
export type SignedUrlQuery = z.infer<typeof signedUrlQuerySchema>;

export const serveLocalQuerySchema = z.object({
  exp: z.string().regex(/^\d+$/),
  sig: z.string().min(1),
  variant: z.enum(['thumb', 'original']).optional(),
});
export type ServeLocalQuery = z.infer<typeof serveLocalQuerySchema>;

export const uploadFileBodySchema = z.object({
  kind: fileKindSchema,
});
export type UploadFileBody = z.infer<typeof uploadFileBodySchema>;

export const uploadFileResponseSchema = z.object({
  fileId: z.string().uuid(),
  publicId: z.string(),
  kind: fileKindSchema,
  sizeBytes: z.number().int(),
  mime: z.string(),
  url: z.string().optional(),
});
export type UploadFileResponse = z.infer<typeof uploadFileResponseSchema>;

export const signedUrlResponseSchema = z.object({
  url: z.string(),
  expiresAt: z.string(),
});
export type SignedUrlResponse = z.infer<typeof signedUrlResponseSchema>;

export const signedUrlRenderingSchema = z.object({
  status: z.literal('rendering'),
});
export type SignedUrlRendering = z.infer<typeof signedUrlRenderingSchema>;

/** The multipart form of `POST /files` (the `file` part is read by multer, `kind` by uploadFileBodySchema). */
export const uploadFileMultipartSchema = uploadFileBodySchema
  .extend({
    file: z.string().meta({ format: 'binary', description: 'PDF, JPEG or PNG; at most 5 MB.' }),
  })
  .meta({ id: 'UploadFileMultipart' });

/** Enveloped bodies as sent over the wire (`{ data }`), for the OpenAPI file (#44). */
export const uploadFileEnvelopeSchema = dataEnvelope(uploadFileResponseSchema).meta({
  id: 'UploadFileResponse',
});
export const signedUrlEnvelopeSchema = dataEnvelope(signedUrlResponseSchema).meta({
  id: 'SignedUrlResponse',
});
export const signedUrlRenderingEnvelopeSchema = dataEnvelope(signedUrlRenderingSchema).meta({
  id: 'SignedUrlRenderingResponse',
});
