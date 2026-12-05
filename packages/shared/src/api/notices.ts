import { z } from 'zod';
import { cursorQuerySchema, dataEnvelope, listEnvelope, uuidSchema } from './common';

const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

function isValidIsoDateTime(value: string): boolean {
  const match = ISO_DATETIME_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

const isoDateTimeStringSchema = z
  .string()
  .refine(isValidIsoDateTime, 'Must be a valid ISO-8601 datetime with timezone offset');

export const noticeCreatorSchema = z
  .object({
    id: uuidSchema,
    fullName: z.string(),
  })
  .meta({ id: 'NoticeCreator' });
export type NoticeCreator = z.infer<typeof noticeCreatorSchema>;

export const noticeDtoSchema = z
  .object({
    id: uuidSchema,
    buildingId: uuidSchema,
    buildingName: z.string(),
    title: z.string(),
    body: z.string(),
    pinned: z.boolean(),
    expiresAt: z.string().nullable(),
    createdBy: noticeCreatorSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'NoticeDto' });
export type NoticeDto = z.infer<typeof noticeDtoSchema>;

export const listNoticesQuerySchema = cursorQuerySchema.extend({
  cursor: uuidSchema.optional(),
  buildingId: uuidSchema.optional(),
});
export type ListNoticesQuery = z.infer<typeof listNoticesQuerySchema>;

export const noticesListResponseSchema = listEnvelope(noticeDtoSchema).meta({
  id: 'NoticesListResponse',
});
export type NoticesListResponse = z.infer<typeof noticesListResponseSchema>;

export const createNoticeRequestSchema = z
  .object({
    buildingId: uuidSchema,
    title: z
      .string()
      .trim()
      .min(3, 'Title must be at least 3 characters')
      .max(120, 'Title must be at most 120 characters'),
    body: z.string().trim().min(1, 'Body is required').max(5000, 'Body must be at most 5000 characters'),
    pinned: z.boolean().default(false),
    expiresAt: isoDateTimeStringSchema.nullable().optional(),
  })
  .meta({ id: 'CreateNoticeRequest' });
export type CreateNoticeRequest = z.infer<typeof createNoticeRequestSchema>;

export const updateNoticeRequestSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3, 'Title must be at least 3 characters')
      .max(120, 'Title must be at most 120 characters')
      .optional(),
    body: z
      .string()
      .trim()
      .min(1, 'Body is required')
      .max(5000, 'Body must be at most 5000 characters')
      .optional(),
    pinned: z.boolean().optional(),
    expiresAt: isoDateTimeStringSchema.nullable().optional(),
  })
  .meta({ id: 'UpdateNoticeRequest' });
export type UpdateNoticeRequest = z.infer<typeof updateNoticeRequestSchema>;

export const noticeResponseSchema = dataEnvelope(noticeDtoSchema).meta({
  id: 'NoticeResponse',
});
export type NoticeResponse = z.infer<typeof noticeResponseSchema>;

export const deleteNoticeDataSchema = z
  .object({
    deleted: z.boolean(),
  })
  .meta({ id: 'DeleteNoticeData' });

export const deleteNoticeResponseSchema = dataEnvelope(deleteNoticeDataSchema).meta({
  id: 'DeleteNoticeResponse',
});
export type DeleteNoticeResponse = z.infer<typeof deleteNoticeResponseSchema>;
