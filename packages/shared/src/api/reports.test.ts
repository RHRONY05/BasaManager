import { describe, expect, it } from 'vitest';
import { createStatementRequestSchema, createStatementResponseSchema } from './reports';

const VALID_UUID = '00000000-0000-4000-8000-000000000001';

describe('shared reports schemas', () => {
  it('accepts a valid building monthly statement request or lease date-range request', () => {
    expect(createStatementRequestSchema.safeParse({ buildingId: VALID_UUID, month: '2026-02' }).success).toBe(
      true,
    );
    expect(
      createStatementRequestSchema.safeParse({
        leaseId: VALID_UUID,
        from: '2026-01-01',
        to: '2026-02-28',
      }).success,
    ).toBe(true);
    expect(
      createStatementRequestSchema.safeParse({
        leaseId: VALID_UUID,
        from: '2026-02-01',
        to: '2026-02-01',
      }).success,
    ).toBe(true);
  });

  it('rejects empty, hybrid, invalid-date, out-of-order, or non-uuid statement requests', () => {
    const invalidBodies: unknown[] = [
      {},
      { buildingId: VALID_UUID, month: '2026-02', leaseId: VALID_UUID, from: '2026-01-01', to: '2026-01-31' },
      { buildingId: VALID_UUID, month: '2026-13' },
      { buildingId: VALID_UUID, month: '2026-02-01' },
      { buildingId: 'nope', month: '2026-02' },
      { leaseId: VALID_UUID, from: '2026-03-01', to: '2026-02-01' },
      { leaseId: VALID_UUID, from: 'yesterday', to: '2026-02-01' },
      { leaseId: VALID_UUID, from: '2026-02-30', to: '2026-03-01' },
      { leaseId: VALID_UUID, from: '2026-01-01' },
    ];
    for (const body of invalidBodies) {
      expect(createStatementRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('validates createStatementResponseSchema', () => {
    expect(createStatementResponseSchema.safeParse({ data: { fileId: VALID_UUID } }).success).toBe(true);
  });
});
