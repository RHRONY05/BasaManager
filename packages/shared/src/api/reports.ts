import { z } from 'zod';
import { dataEnvelope, uuidSchema } from './common';
import { yearMonthSchema } from './dashboards';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export const calendarDateSchema = z
  .string()
  .refine(isValidCalendarDate, 'Date must be a valid YYYY-MM-DD calendar date');
export type CalendarDate = z.infer<typeof calendarDateSchema>;

export const buildingStatementRequestSchema = z
  .strictObject({
    buildingId: uuidSchema,
    month: yearMonthSchema,
  })
  .meta({ id: 'BuildingStatementRequest' });
export type BuildingStatementRequest = z.infer<typeof buildingStatementRequestSchema>;

export const leaseStatementRequestSchema = z
  .strictObject({
    leaseId: uuidSchema,
    from: calendarDateSchema,
    to: calendarDateSchema,
  })
  .refine((value) => value.from <= value.to, {
    path: ['to'],
    message: 'End date must be on or after start date',
  })
  .meta({ id: 'LeaseStatementRequest' });
export type LeaseStatementRequest = z.infer<typeof leaseStatementRequestSchema>;

export const createStatementRequestSchema = z
  .union([buildingStatementRequestSchema, leaseStatementRequestSchema])
  .meta({ id: 'CreateStatementRequest' });
export type CreateStatementRequest = z.infer<typeof createStatementRequestSchema>;

export const createStatementDataSchema = z
  .object({
    fileId: uuidSchema,
  })
  .meta({ id: 'CreateStatementData' });
export type CreateStatementData = z.infer<typeof createStatementDataSchema>;

export const createStatementResponseSchema = dataEnvelope(createStatementDataSchema).meta({
  id: 'CreateStatementResponse',
});
