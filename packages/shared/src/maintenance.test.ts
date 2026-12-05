import { describe, expect, it } from 'vitest';
import {
  assignMaintenanceSchema,
  createMaintenanceRequestSchema,
  listMaintenanceQuerySchema,
  maintenanceCommentSchema,
  maintenanceDetailEnvelopeSchema,
  maintenanceDetailResponseSchema,
  maintenanceEventEnvelopeSchema,
  maintenanceEventResponseSchema,
  maintenanceListResponseSchema,
  maintenanceRequestEnvelopeSchema,
  maintenanceRequestResponseSchema,
  maintenanceRequestsListEnvelopeSchema,
  maintenanceStatusChangeSchema,
  type MaintenanceDetailResponse,
  type MaintenanceEventResponse,
  type MaintenanceListResponse,
  type MaintenanceRequestResponse,
} from './api/maintenance';
import { newId } from './ids';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

describe('createMaintenanceRequestSchema', () => {
  const basePayload = {
    leaseId: UUID_1,
    category: 'plumbing' as const,
    title: 'Kitchen sink leak',
    description: 'Pipe under the sink is dripping.',
  };

  const parseCreate = (overrides: Record<string, unknown>) =>
    createMaintenanceRequestSchema.safeParse({ ...basePayload, ...overrides });

  it('applies defaults for priority and photoFileIds and trims text fields', () => {
    const parsed = createMaintenanceRequestSchema.parse({
      ...basePayload,
      title: '  Kitchen sink leak  ',
      description: '  Pipe under the sink is dripping.  ',
    });

    expect(parsed).toEqual({
      leaseId: UUID_1,
      category: 'plumbing',
      priority: 'normal',
      title: 'Kitchen sink leak',
      description: 'Pipe under the sink is dripping.',
      photoFileIds: [],
    });
  });

  it('enforces title length bounds 3..120 after trimming', () => {
    expect(parseCreate({ title: 'ab' }).success).toBe(false);
    expect(parseCreate({ title: '  ab  ' }).success).toBe(false);
    expect(parseCreate({ title: '  abc  ' }).success).toBe(true);
    expect(parseCreate({ title: 'a'.repeat(120) }).success).toBe(true);
    expect(parseCreate({ title: 'a'.repeat(121) }).success).toBe(false);
  });

  it('enforces description length bounds 1..2000 after trimming', () => {
    expect(parseCreate({ description: '' }).success).toBe(false);
    expect(parseCreate({ description: '   ' }).success).toBe(false);
    expect(parseCreate({ description: ' x ' }).success).toBe(true);
    expect(parseCreate({ description: 'a'.repeat(2000) }).success).toBe(true);
    expect(parseCreate({ description: 'a'.repeat(2001) }).success).toBe(false);
  });

  it('accepts up to 3 distinct photoFileIds and rejects >3, duplicates, or invalid UUIDs', () => {
    expect(parseCreate({ photoFileIds: [UUID_1, UUID_2, UUID_3] }).success).toBe(true);
    expect(parseCreate({ photoFileIds: [UUID_1, UUID_2, UUID_3, UUID_4] }).success).toBe(false);
    expect(parseCreate({ photoFileIds: [UUID_1, UUID_1] }).success).toBe(false);
    expect(parseCreate({ photoFileIds: ['not-a-uuid'] }).success).toBe(false);
  });

  it('validates category and priority enums', () => {
    expect(parseCreate({ priority: 'urgent' }).success).toBe(true);
    expect(parseCreate({ category: 'roofing' }).success).toBe(false);
    expect(parseCreate({ priority: 'critical' }).success).toBe(false);
  });
});

describe('listMaintenanceQuerySchema', () => {
  it('defaults limit to 25 and parses cursor/limit filters', () => {
    expect(listMaintenanceQuerySchema.parse({})).toEqual({ limit: 25 });
    const parsed = listMaintenanceQuerySchema.parse({
      status: 'open',
      buildingId: UUID_1,
      priority: 'urgent',
      assignedToMe: 'true',
      cursor: UUID_2,
      limit: '50',
    });
    expect(parsed).toEqual({
      status: 'open',
      buildingId: UUID_1,
      priority: 'urgent',
      assignedToMe: true,
      cursor: UUID_2,
      limit: 50,
    });
  });

  it('parses assignedToMe strictly from true/false strings or booleans', () => {
    expect(listMaintenanceQuerySchema.parse({ assignedToMe: 'true' }).assignedToMe).toBe(true);
    expect(listMaintenanceQuerySchema.parse({ assignedToMe: 'false' }).assignedToMe).toBe(false);
    expect(listMaintenanceQuerySchema.parse({ assignedToMe: true }).assignedToMe).toBe(true);
    expect(listMaintenanceQuerySchema.parse({ assignedToMe: false }).assignedToMe).toBe(false);

    for (const invalid of ['1', '0', 'yes', 'TRUE', '']) {
      expect(listMaintenanceQuerySchema.safeParse({ assignedToMe: invalid }).success).toBe(false);
    }
  });

  it('reuses limit bounds from cursorQuerySchema', () => {
    expect(listMaintenanceQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(listMaintenanceQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });
});

describe('assignMaintenanceSchema', () => {
  it('requires a valid membershipId uuid', () => {
    expect(assignMaintenanceSchema.parse({ membershipId: UUID_1 })).toEqual({ membershipId: UUID_1 });
    expect(assignMaintenanceSchema.safeParse({ membershipId: 'bad' }).success).toBe(false);
    expect(assignMaintenanceSchema.safeParse({}).success).toBe(false);
  });
});

describe('maintenanceStatusChangeSchema', () => {
  it.each(['in_progress', 'resolved', 'closed', 'open'] as const)('accepts target status %s', (to) => {
    expect(maintenanceStatusChangeSchema.parse({ to })).toEqual({ to });
  });

  it("rejects to: 'assigned' and unknown statuses", () => {
    expect(maintenanceStatusChangeSchema.safeParse({ to: 'assigned' }).success).toBe(false);
    expect(maintenanceStatusChangeSchema.safeParse({ to: 'cancelled' }).success).toBe(false);
  });

  it('trims optional note and enforces max 1000 chars', () => {
    expect(maintenanceStatusChangeSchema.parse({ to: 'resolved', note: '  Fixed pipe  ' })).toEqual({
      to: 'resolved',
      note: 'Fixed pipe',
    });
    const maxNote = maintenanceStatusChangeSchema.safeParse({ to: 'resolved', note: 'a'.repeat(1000) });
    const overNote = maintenanceStatusChangeSchema.safeParse({ to: 'resolved', note: 'a'.repeat(1001) });
    expect(maxNote.success).toBe(true);
    expect(overNote.success).toBe(false);
  });
});

describe('maintenanceCommentSchema', () => {
  it('requires trimmed body 1..2000 and optional fileId uuid', () => {
    expect(maintenanceCommentSchema.parse({ body: '  Plumber arriving at 11 AM  ' })).toEqual({
      body: 'Plumber arriving at 11 AM',
    });
    expect(maintenanceCommentSchema.parse({ body: 'See photo', fileId: UUID_1 })).toEqual({
      body: 'See photo',
      fileId: UUID_1,
    });
    expect(maintenanceCommentSchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(maintenanceCommentSchema.safeParse({ body: 'a'.repeat(2000) }).success).toBe(true);
    expect(maintenanceCommentSchema.safeParse({ body: 'a'.repeat(2001) }).success).toBe(false);
    expect(maintenanceCommentSchema.safeParse({ body: 'hi', fileId: 'not-uuid' }).success).toBe(false);
  });
});

describe('maintenance response schemas', () => {
  const sampleRequest: MaintenanceRequestResponse = {
    id: newId(),
    buildingId: UUID_1,
    buildingName: 'Rahman Villa',
    unitId: UUID_2,
    unitLabel: '4A',
    leaseId: UUID_3,
    createdBy: { id: UUID_4, fullName: 'Nusrat Jahan' },
    category: 'plumbing',
    priority: 'normal',
    title: 'Kitchen sink leak',
    description: 'Water dripping under sink',
    status: 'resolved',
    assignee: { membershipId: UUID_1, fullName: 'Jamal Uddin' },
    resolvedAt: '2026-11-10T10:00:00.000Z',
    closedAt: null,
    reopenCount: 0,
    createdAt: '2026-11-08T10:00:00.000Z',
    updatedAt: '2026-11-10T10:00:00.000Z',
    photoFileIds: [UUID_2],
    canReopenUntil: '2026-11-17T10:00:00.000Z',
  };

  const sampleEvent: MaintenanceEventResponse = {
    id: newId(),
    kind: 'status',
    actor: { id: UUID_1, fullName: 'Jamal Uddin' },
    fromStatus: 'in_progress',
    toStatus: 'resolved',
    body: 'Pipe sealed',
    fileId: null,
    createdAt: '2026-11-10T10:00:00.000Z',
  };

  it('validates request, event, detail, list, and HTTP envelope shapes', () => {
    expect(maintenanceRequestResponseSchema.parse(sampleRequest)).toEqual(sampleRequest);
    expect(maintenanceEventResponseSchema.parse(sampleEvent)).toEqual(sampleEvent);

    const detail: MaintenanceDetailResponse = {
      ...sampleRequest,
      events: [sampleEvent],
      allowedActions: ['close', 'reopen', 'comment'],
    };
    expect(maintenanceDetailResponseSchema.parse(detail)).toEqual(detail);

    const list: MaintenanceListResponse = { items: [sampleRequest], nextCursor: null };
    expect(maintenanceListResponseSchema.parse(list)).toEqual(list);

    expect(maintenanceRequestEnvelopeSchema.parse({ data: sampleRequest })).toEqual({ data: sampleRequest });
    expect(maintenanceDetailEnvelopeSchema.parse({ data: detail })).toEqual({ data: detail });
    expect(maintenanceEventEnvelopeSchema.parse({ data: sampleEvent })).toEqual({ data: sampleEvent });

    const listEnvelope = { data: [sampleRequest], page: { nextCursor: null } };
    expect(maintenanceRequestsListEnvelopeSchema.parse(listEnvelope)).toEqual(listEnvelope);
  });

  it('supports nullable assignee and timestamps on open requests', () => {
    const openReq: MaintenanceRequestResponse = {
      ...sampleRequest,
      status: 'open',
      assignee: null,
      resolvedAt: null,
      closedAt: null,
      photoFileIds: [],
      canReopenUntil: null,
    };
    expect(maintenanceRequestResponseSchema.parse(openReq)).toEqual(openReq);
  });
});
