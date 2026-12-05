import { describe, expect, it } from 'vitest';
import { createDocumentRequestSchema, documentDtoSchema, documentsListResponseSchema } from './documents';

const UUID = '11111111-1111-4111-8111-111111111111';

describe('shared document schemas', () => {
  it('validates create document request kinds', () => {
    for (const kind of ['nid_front', 'nid_back', 'agreement', 'other'] as const) {
      const parsed = createDocumentRequestSchema.parse({ kind, fileId: UUID });
      expect(parsed).toEqual({ kind, fileId: UUID });
    }

    expect(createDocumentRequestSchema.safeParse({ kind: 'passport', fileId: UUID }).success).toBe(false);
    expect(createDocumentRequestSchema.safeParse({ kind: 'other', fileId: 'not-a-uuid' }).success).toBe(
      false,
    );
  });

  it('validates document DTO and list envelope', () => {
    const doc = documentDtoSchema.parse({
      id: UUID,
      leaseId: UUID,
      kind: 'agreement',
      fileId: UUID,
      mime: 'application/pdf',
      sizeBytes: 1234,
      uploadedBy: { id: UUID, fullName: 'Abdur Rahman' },
      createdAt: '2026-04-01T08:00:00.000Z',
    });

    const list = documentsListResponseSchema.parse({ data: [doc] });
    expect(list.data).toHaveLength(1);
  });
});
