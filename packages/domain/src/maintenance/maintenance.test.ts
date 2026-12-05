import { describe, expect, it } from 'vitest';
import {
  AUTO_CLOSE_DAYS,
  REOPEN_WINDOW_DAYS,
  allowedActions,
  assign,
  reopenDeadline,
  shouldAutoClose,
  transition,
  type Actor,
  type MaintenanceAction,
  type MaintenanceStatus,
  type TransitionResult,
} from './index.js';

const ALL_STATUSES: readonly MaintenanceStatus[] = ['open', 'assigned', 'in_progress', 'resolved', 'closed'];

const ALL_ACTORS: readonly Actor[] = ['landlord', 'caretaker', 'tenant'];

const RESOLVED_AT = new Date('2026-11-10T10:00:00.000Z');
const WITHIN_WINDOW = new Date('2026-11-11T10:00:00.000Z');
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const VALID_TRANSITIONS = new Set([
  'landlord:assigned->in_progress',
  'landlord:in_progress->resolved',
  'landlord:resolved->closed',
  'caretaker:assigned->in_progress',
  'caretaker:in_progress->resolved',
  'caretaker:resolved->closed',
  'tenant:resolved->closed',
  'tenant:resolved->open',
]);

interface TransitionCase {
  from: MaintenanceStatus;
  to: MaintenanceStatus;
  actor: Actor;
  expectedOk: boolean;
}

interface AssignCase {
  status: MaintenanceStatus;
  actor: Actor;
  expected: TransitionResult;
}

interface AllowedActionsCase {
  status: MaintenanceStatus;
  actor: Actor;
  now?: Date;
  resolvedAt?: Date | null;
  expected: MaintenanceAction[];
}

describe('maintenance constants', () => {
  it('uses a 7-day reopen window and 7-day auto-close window', () => {
    expect(REOPEN_WINDOW_DAYS).toBe(7);
    expect(AUTO_CLOSE_DAYS).toBe(7);
  });
});

describe('transition — exhaustive 5x5x3 matrix', () => {
  const cases: TransitionCase[] = [];

  for (const actor of ALL_ACTORS) {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        cases.push({
          from,
          to,
          actor,
          expectedOk: VALID_TRANSITIONS.has(`${actor}:${from}->${to}`),
        });
      }
    }
  }

  it.each(cases)('$actor: $from -> $to (valid=$expectedOk)', ({ from, to, actor, expectedOk }) => {
    const result = transition(from, to, {
      actor,
      now: WITHIN_WINDOW,
      resolvedAt: from === 'resolved' ? RESOLVED_AT : null,
      hasAssignee: from !== 'open',
    });

    if (expectedOk) {
      expect(result).toEqual({ ok: true, status: to });
    } else {
      expect(result).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
    }
  });

  it('accepts TransitionContext without optional hasAssignee', () => {
    const result = transition('assigned', 'in_progress', {
      actor: 'caretaker',
      now: WITHIN_WINDOW,
      resolvedAt: null,
    });
    expect(result).toEqual({ ok: true, status: 'in_progress' });
  });
});

describe('transition — tenant reopen window boundaries', () => {
  it('allows reopen at 6d 23h 59m after resolvedAt', () => {
    const almostSevenDays = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY - 60 * 1000);
    const result = transition('resolved', 'open', {
      actor: 'tenant',
      now: almostSevenDays,
      resolvedAt: RESOLVED_AT,
    });
    expect(result).toEqual({ ok: true, status: 'open' });
  });

  it('rejects reopen at exactly 7d after resolvedAt', () => {
    const exactSevenDays = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY);
    const result = transition('resolved', 'open', {
      actor: 'tenant',
      now: exactSevenDays,
      resolvedAt: RESOLVED_AT,
    });
    expect(result).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
  });

  it('rejects reopen after 7d', () => {
    const afterSevenDays = new Date(RESOLVED_AT.getTime() + 8 * MS_PER_DAY);
    const result = transition('resolved', 'open', {
      actor: 'tenant',
      now: afterSevenDays,
      resolvedAt: RESOLVED_AT,
    });
    expect(result).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
  });

  it('rejects reopen when resolvedAt is null', () => {
    const result = transition('resolved', 'open', {
      actor: 'tenant',
      now: WITHIN_WINDOW,
      resolvedAt: null,
    });
    expect(result).toEqual({ ok: false, code: 'INVALID_TRANSITION' });
  });

  it('allows tenant to close a resolved request even after 7 days', () => {
    const afterSevenDays = new Date(RESOLVED_AT.getTime() + 10 * MS_PER_DAY);
    const result = transition('resolved', 'closed', {
      actor: 'tenant',
      now: afterSevenDays,
      resolvedAt: RESOLVED_AT,
    });
    expect(result).toEqual({ ok: true, status: 'closed' });
  });
});

describe('assign — exhaustive 5x3 matrix', () => {
  const cases: AssignCase[] = [
    { status: 'open', actor: 'landlord', expected: { ok: true, status: 'assigned' } },
    { status: 'assigned', actor: 'landlord', expected: { ok: true, status: 'assigned' } },
    { status: 'in_progress', actor: 'landlord', expected: { ok: true, status: 'in_progress' } },
    { status: 'resolved', actor: 'landlord', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'closed', actor: 'landlord', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'open', actor: 'caretaker', expected: { ok: true, status: 'assigned' } },
    { status: 'assigned', actor: 'caretaker', expected: { ok: true, status: 'assigned' } },
    { status: 'in_progress', actor: 'caretaker', expected: { ok: true, status: 'in_progress' } },
    { status: 'resolved', actor: 'caretaker', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'closed', actor: 'caretaker', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'open', actor: 'tenant', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'assigned', actor: 'tenant', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'in_progress', actor: 'tenant', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'resolved', actor: 'tenant', expected: { ok: false, code: 'INVALID_TRANSITION' } },
    { status: 'closed', actor: 'tenant', expected: { ok: false, code: 'INVALID_TRANSITION' } },
  ];

  it.each(cases)('$actor assigning in $status', ({ status, actor, expected }) => {
    expect(assign(status, { actor })).toEqual(expected);
  });
});

describe('allowedActions', () => {
  const cases: AllowedActionsCase[] = [
    { status: 'open', actor: 'landlord', expected: ['assign', 'comment'] },
    { status: 'assigned', actor: 'landlord', expected: ['assign', 'start', 'comment'] },
    { status: 'in_progress', actor: 'landlord', expected: ['assign', 'resolve', 'comment'] },
    { status: 'resolved', actor: 'landlord', expected: ['close', 'comment'] },
    { status: 'closed', actor: 'landlord', expected: [] },
    { status: 'open', actor: 'caretaker', expected: ['assign', 'comment'] },
    { status: 'assigned', actor: 'caretaker', expected: ['assign', 'start', 'comment'] },
    { status: 'in_progress', actor: 'caretaker', expected: ['assign', 'resolve', 'comment'] },
    { status: 'resolved', actor: 'caretaker', expected: ['close', 'comment'] },
    { status: 'closed', actor: 'caretaker', expected: [] },
    { status: 'open', actor: 'tenant', expected: ['comment'] },
    { status: 'assigned', actor: 'tenant', expected: ['comment'] },
    { status: 'in_progress', actor: 'tenant', expected: ['comment'] },
    { status: 'resolved', actor: 'tenant', expected: ['close', 'reopen', 'comment'] },
    {
      status: 'resolved',
      actor: 'tenant',
      now: new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY),
      expected: ['close', 'comment'],
    },
    { status: 'resolved', actor: 'tenant', resolvedAt: null, expected: ['close', 'comment'] },
    { status: 'closed', actor: 'tenant', expected: [] },
  ];

  it.each(cases)('$actor in $status -> $expected', ({ status, actor, now, resolvedAt, expected }) => {
    const defaultResolvedAt = status === 'resolved' || status === 'closed' ? RESOLVED_AT : null;
    const result = allowedActions(status, {
      actor,
      now: now ?? WITHIN_WINDOW,
      resolvedAt: resolvedAt === undefined ? defaultResolvedAt : resolvedAt,
    });
    expect(result).toEqual(expected);
  });
});

describe('shouldAutoClose', () => {
  it('returns false before 7 days', () => {
    const justBefore = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY - 1);
    expect(shouldAutoClose('resolved', RESOLVED_AT, justBefore)).toBe(false);
  });

  it('returns true at exactly 7 days and after', () => {
    const exactSevenDays = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY);
    const afterSevenDays = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY + 1000);
    expect(shouldAutoClose('resolved', RESOLVED_AT, exactSevenDays)).toBe(true);
    expect(shouldAutoClose('resolved', RESOLVED_AT, afterSevenDays)).toBe(true);
  });

  it('returns false when resolvedAt is null or status is not resolved', () => {
    const longAfter = new Date(RESOLVED_AT.getTime() + 30 * MS_PER_DAY);
    expect(shouldAutoClose('resolved', null, longAfter)).toBe(false);
    for (const status of ['open', 'assigned', 'in_progress', 'closed'] as const) {
      expect(shouldAutoClose(status, RESOLVED_AT, longAfter)).toBe(false);
    }
  });
});

describe('reopenDeadline', () => {
  it('returns resolvedAt + 7 days when status is resolved', () => {
    const expected = new Date(RESOLVED_AT.getTime() + 7 * MS_PER_DAY);
    expect(reopenDeadline('resolved', RESOLVED_AT)).toEqual(expected);
  });

  it('returns null when resolvedAt is null or status is not resolved', () => {
    expect(reopenDeadline('resolved', null)).toBeNull();
    for (const status of ['open', 'assigned', 'in_progress', 'closed'] as const) {
      expect(reopenDeadline(status, RESOLVED_AT)).toBeNull();
    }
  });
});
