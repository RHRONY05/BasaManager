/**
 * Pure maintenance state machine, assignment rules, reopen window, and auto-close logic.
 * No DB, no I/O, no system clock reads; all timestamps are passed in by the caller.
 */

export type MaintenanceStatus = 'open' | 'assigned' | 'in_progress' | 'resolved' | 'closed';

export type Actor = 'landlord' | 'caretaker' | 'tenant';

export type MaintenanceAction = 'assign' | 'start' | 'resolve' | 'close' | 'reopen' | 'comment';

export const REOPEN_WINDOW_DAYS = 7;
export const AUTO_CLOSE_DAYS = 7;
export const AUTO_CLOSE_NOTE = 'Closed automatically after 7 days';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const REOPEN_WINDOW_MS = REOPEN_WINDOW_DAYS * MS_PER_DAY;
const AUTO_CLOSE_MS = AUTO_CLOSE_DAYS * MS_PER_DAY;

export interface TransitionContext {
  actor: Actor;
  now: Date;
  resolvedAt: Date | null;
  hasAssignee?: boolean;
}

export interface AssignContext {
  actor: Actor;
}

export type TransitionResult =
  { ok: true; status: MaintenanceStatus } | { ok: false; code: 'INVALID_TRANSITION' };

function isStaff(actor: Actor): boolean {
  return actor === 'landlord' || actor === 'caretaker';
}

function isWithinReopenWindow(resolvedAt: Date | null, now: Date): boolean {
  if (resolvedAt === null) {
    return false;
  }
  return now.getTime() < resolvedAt.getTime() + REOPEN_WINDOW_MS;
}

/**
 * Computes the deadline until which a resolved request can be reopened by a tenant,
 * or `null` if the request is not resolved or lacks a `resolvedAt` timestamp.
 */
export function reopenDeadline(status: MaintenanceStatus, resolvedAt: Date | null): Date | null {
  if (status !== 'resolved' || resolvedAt === null) {
    return null;
  }
  return new Date(resolvedAt.getTime() + REOPEN_WINDOW_MS);
}

/**
 * Validates and computes the next status for a maintenance status transition.
 * Staff (`landlord`, `caretaker`) advance one step at a time:
 * `assigned -> in_progress -> resolved -> closed`.
 * Tenants may move `resolved -> closed` or reopen `resolved -> open` while `now < resolvedAt + 7 days`.
 * `open -> assigned` happens only via `assign()`, never via `transition()`.
 */
export function transition(
  current: MaintenanceStatus,
  to: MaintenanceStatus,
  ctx: TransitionContext,
): TransitionResult {
  if (isStaff(ctx.actor)) {
    if (current === 'assigned' && to === 'in_progress') {
      return { ok: true, status: 'in_progress' };
    }
    if (current === 'in_progress' && to === 'resolved') {
      return { ok: true, status: 'resolved' };
    }
    if (current === 'resolved' && to === 'closed') {
      return { ok: true, status: 'closed' };
    }
    return { ok: false, code: 'INVALID_TRANSITION' };
  }

  if (current === 'resolved' && to === 'closed') {
    return { ok: true, status: 'closed' };
  }
  if (current === 'resolved' && to === 'open' && isWithinReopenWindow(ctx.resolvedAt, ctx.now)) {
    return { ok: true, status: 'open' };
  }
  return { ok: false, code: 'INVALID_TRANSITION' };
}

/**
 * Validates and computes the resulting status for caretaker assignment or reassignment.
 * Allowed for staff (`landlord`, `caretaker`) when status is `open`, `assigned`, or `in_progress`.
 */
export function assign(current: MaintenanceStatus, ctx: AssignContext): TransitionResult {
  if (!isStaff(ctx.actor)) {
    return { ok: false, code: 'INVALID_TRANSITION' };
  }
  if (current === 'open') {
    return { ok: true, status: 'assigned' };
  }
  if (current === 'assigned' || current === 'in_progress') {
    return { ok: true, status: current };
  }
  return { ok: false, code: 'INVALID_TRANSITION' };
}

/**
 * Returns the list of actions permitted for the caller in the given request state.
 */
export function allowedActions(status: MaintenanceStatus, ctx: TransitionContext): MaintenanceAction[] {
  const actions: MaintenanceAction[] = [];

  if (assign(status, { actor: ctx.actor }).ok) {
    actions.push('assign');
  }
  if (transition(status, 'in_progress', ctx).ok) {
    actions.push('start');
  }
  if (transition(status, 'resolved', ctx).ok) {
    actions.push('resolve');
  }
  if (transition(status, 'closed', ctx).ok) {
    actions.push('close');
  }
  if (transition(status, 'open', ctx).ok) {
    actions.push('reopen');
  }
  // Closed requests are terminal; comments are permitted only while a request is not closed.
  if (status !== 'closed') {
    actions.push('comment');
  }

  return actions;
}

/**
 * Returns true when a request is `resolved` and `now >= resolvedAt + AUTO_CLOSE_DAYS days`.
 */
export function shouldAutoClose(status: MaintenanceStatus, resolvedAt: Date | null, now: Date): boolean {
  if (status !== 'resolved' || resolvedAt === null) {
    return false;
  }
  return now.getTime() >= resolvedAt.getTime() + AUTO_CLOSE_MS;
}
