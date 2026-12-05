import { describe, expect, it } from 'vitest';
import {
  createNoticeRequestSchema,
  listNoticesQuerySchema,
  noticeDtoSchema,
  updateNoticeRequestSchema,
} from './notices';

const UUID = '11111111-1111-4111-8111-111111111111';

describe('shared notice schemas', () => {
  it('validates create notice defaults and bounds', () => {
    const parsed = createNoticeRequestSchema.parse({
      buildingId: UUID,
      title: '  Water pump maintenance  ',
      body: '  Water supply off 10am to 2pm.  ',
    });
    expect(parsed).toEqual({
      buildingId: UUID,
      title: 'Water pump maintenance',
      body: 'Water supply off 10am to 2pm.',
      pinned: false,
    });

    const withExpiry = createNoticeRequestSchema.parse({
      buildingId: UUID,
      title: 'Notice',
      body: 'Details',
      pinned: true,
      expiresAt: '2026-05-01T12:00:00+06:00',
    });
    expect(withExpiry.pinned).toBe(true);
    expect(withExpiry.expiresAt).toBe('2026-05-01T12:00:00+06:00');

    expect(createNoticeRequestSchema.safeParse({ buildingId: UUID, title: 'ab', body: 'ok' }).success).toBe(
      false,
    );
    expect(
      createNoticeRequestSchema.safeParse({ buildingId: UUID, title: 'x'.repeat(121), body: 'ok' }).success,
    ).toBe(false);
    expect(createNoticeRequestSchema.safeParse({ buildingId: UUID, title: 'Valid', body: '' }).success).toBe(
      false,
    );
    expect(
      createNoticeRequestSchema.safeParse({
        buildingId: UUID,
        title: 'Valid',
        body: 'x'.repeat(5001),
      }).success,
    ).toBe(false);
    expect(
      createNoticeRequestSchema.safeParse({
        buildingId: UUID,
        title: 'Valid',
        body: 'Body',
        expiresAt: '2026-02-30T10:00:00Z',
      }).success,
    ).toBe(false);
  });

  it('supports clearing expiresAt via null on patch', () => {
    const patch = updateNoticeRequestSchema.parse({ expiresAt: null, pinned: false });
    expect(patch).toEqual({ expiresAt: null, pinned: false });

    expect(updateNoticeRequestSchema.safeParse({ expiresAt: 'not-a-date' }).success).toBe(false);
  });

  it('validates list query and notice DTO shape', () => {
    const query = listNoticesQuerySchema.parse({ buildingId: UUID, cursor: UUID, limit: '10' });
    expect(query).toEqual({ buildingId: UUID, cursor: UUID, limit: 10 });

    const dto = noticeDtoSchema.parse({
      id: UUID,
      buildingId: UUID,
      buildingName: 'Rahman Villa',
      title: 'Elevator servicing',
      body: 'Scheduled tomorrow',
      pinned: false,
      expiresAt: null,
      createdBy: { id: UUID, fullName: 'Abdur Rahman' },
      createdAt: '2026-04-01T08:00:00.000Z',
      updatedAt: '2026-04-01T08:00:00.000Z',
    });
    expect(dto.createdBy.fullName).toBe('Abdur Rahman');
  });
});
