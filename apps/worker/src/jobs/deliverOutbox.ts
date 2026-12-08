import nodemailer from 'nodemailer';
import * as webpush from 'web-push';
import { tsImport } from 'tsx/esm/api';
import { formatMoney, resolvePreferences, staffRooms, type NotificationType } from '@bm/shared';
import type { Job, JobContext } from './index.js';
import { withJobLock } from '../lib/jobLock.js';
import { createGuardedEmitter, sanitizeError, type SocketEmitter } from '../lib/socketEmitter.js';

type RenderOutboxEmailFn = (
  type: string,
  payload: Record<string, unknown>,
  appUrl: string,
) => Promise<{ to: string; subject: string; html: string; text: string } | null>;

let cachedRenderOutboxEmail: RenderOutboxEmailFn | undefined;

async function getRenderOutboxEmail(): Promise<RenderOutboxEmailFn> {
  if (!cachedRenderOutboxEmail) {
    const mod = (await tsImport('../emails/render.js', import.meta.url)) as {
      renderOutboxEmail: RenderOutboxEmailFn;
    };
    cachedRenderOutboxEmail = mod.renderOutboxEmail;
  }
  return cachedRenderOutboxEmail;
}

export const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';
export const MAX_OUTBOX_ATTEMPTS = 5;
export const BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000] as const;

const STALE_LOCK_MS = 5 * 60_000;
const SMTP_TIMEOUT_MS = 20_000;
const PUSH_TIMEOUT_MS = 10_000;
const BATCH_SIZE = 50;
const DEFAULT_MAIL_FROM = 'BasaManager <no-reply@notify.basamanager.rhrony05.me>';
const DEFAULT_APP_URL = 'http://localhost:5173';
const DEFAULT_VAPID_SUBJECT = 'mailto:muhammadrony147@gmail.com';

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailSender {
  sendMail(message: EmailMessage): Promise<unknown>;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushSender {
  sendNotification(subscription: PushSubscriptionInput, payload: string): Promise<unknown>;
}

export type { SocketEmitter };

export interface DeliverOutboxDeps {
  emailSender?: EmailSender | null;
  pushSender?: PushSender | null;
  emitter?: SocketEmitter | null;
  now?: () => Date;
}

export interface ClaimedOutboxRow {
  id: string;
  orgId: string | null;
  type: string;
  payload: unknown;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  lockedAt: Date | null;
  createdAt: Date;
}

export interface DeliverOutboxStats {
  claimed: number;
  delivered: number;
  skipped: number;
  retried: number;
  failed: number;
}

interface RecipientTarget {
  userId: string | null;
  email: string | null;
  fullName: string | null;
  role?: string;
  linkOverride?: string;
}

interface SocketBroadcast {
  rooms: string[];
  event: string;
  data: Record<string, unknown>;
}

interface DeliveryPlan {
  recipients: RecipientTarget[];
  title: string;
  body: string;
  link: string;
  emailPayload: Record<string, unknown>;
  socketEvents: SocketBroadcast[];
}

interface DeliveryProgress {
  inAppUserIds: string[];
  emailKeys: string[];
  pushKeys: string[];
  socketEmitted: boolean;
}

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

class OutboxLockLostError extends Error {
  constructor(outboxId: string) {
    super(`Outbox lock lost for message ${outboxId}`);
    this.name = 'OutboxLockLostError';
  }
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === 'object') {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = toJsonValue(v);
      }
    }
    return out;
  }
  return String(value);
}

function readDeliveryProgress(payloadObj: Record<string, unknown>): DeliveryProgress {
  const raw = asRecord(payloadObj._delivery);
  return {
    inAppUserIds: [...new Set(asStringArray(raw.inAppUserIds))],
    emailKeys: [...new Set(asStringArray(raw.emailKeys))],
    pushKeys: [...new Set(asStringArray(raw.pushKeys))],
    socketEmitted: raw.socketEmitted === true,
  };
}

function withDeliveryProgress(payloadObj: Record<string, unknown>, progress: DeliveryProgress): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(payloadObj)) {
    if (k !== '_delivery' && v !== undefined) {
      out[k] = toJsonValue(v);
    }
  }
  out._delivery = {
    inAppUserIds: progress.inAppUserIds,
    emailKeys: progress.emailKeys,
    pushKeys: progress.pushKeys,
    socketEmitted: progress.socketEmitted,
  };
  return out;
}

function stripDeliveryProgress(payloadObj: Record<string, unknown>): Record<string, unknown> {
  const { _delivery: _ignored, ...rest } = payloadObj;
  return rest;
}

function recipientEmailKey(recipient: RecipientTarget): string | null {
  if (recipient.userId) return recipient.userId;
  if (recipient.email) return `email:${recipient.email.toLowerCase()}`;
  return null;
}

function lockWhere(row: ClaimedOutboxRow): { id: string; status: 'processing'; lockedAt?: Date } {
  return row.lockedAt
    ? { id: row.id, status: 'processing', lockedAt: row.lockedAt }
    : { id: row.id, status: 'processing' };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  return undefined;
}

function formatDateYmd(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function formatMonthYm(value: Date | string | null | undefined): string | undefined {
  const ymd = formatDateYmd(value);
  return ymd && ymd.length >= 7 ? ymd.slice(0, 7) : undefined;
}

function getHttpStatusCode(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const record = err as Record<string, unknown>;
  if (typeof record.statusCode === 'number') return record.statusCode;
  if (typeof record.status === 'number') return record.status;
  return undefined;
}

export const sanitizeOutboxError = sanitizeError;

function resolveEmailSender(ctx: JobContext, deps?: DeliverOutboxDeps): EmailSender | null {
  if (deps && 'emailSender' in deps) {
    return deps.emailSender ?? null;
  }
  const smtpUrl = ctx.env?.SMTP_URL;
  if (!smtpUrl) return null;
  const transporter = nodemailer.createTransport({
    url: smtpUrl,
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });
  return {
    sendMail: (msg) => transporter.sendMail(msg),
  };
}

function resolvePushSender(ctx: JobContext, deps?: DeliverOutboxDeps): PushSender | null {
  if (deps && 'pushSender' in deps) {
    return deps.pushSender ?? null;
  }
  const publicKey = ctx.env?.VAPID_PUBLIC_KEY;
  const privateKey = ctx.env?.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;

  const subject = ctx.env?.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return {
    sendNotification: (sub, payload) => webpush.sendNotification(sub, payload, { timeout: PUSH_TIMEOUT_MS }),
  };
}

function resolveEmitter(ctx: JobContext, deps?: DeliverOutboxDeps): SocketEmitter | null {
  if (deps && 'emitter' in deps) {
    return deps.emitter ?? null;
  }
  return createGuardedEmitter(ctx);
}

function dedupeRecipients(targets: RecipientTarget[]): RecipientTarget[] {
  const seenUsers = new Set<string>();
  const seenEmails = new Set<string>();
  const out: RecipientTarget[] = [];

  for (const t of targets) {
    if (t.userId) {
      if (seenUsers.has(t.userId)) continue;
      seenUsers.add(t.userId);
      out.push(t);
    } else if (t.email) {
      const normalized = t.email.toLowerCase();
      if (seenEmails.has(normalized)) continue;
      seenEmails.add(normalized);
      out.push(t);
    }
  }
  return out;
}

function buildReminderCopy(
  kind: string,
  unitLabel: string | undefined,
  balancePoisha: number,
  dueDateStr: string | undefined,
): { title: string; body: string } {
  const unitSuffix = unitLabel ? ` (${unitLabel})` : '';
  const dueSuffix = dueDateStr ? ` on ${dueDateStr}` : '';
  const amountStr = formatMoney(balancePoisha);

  switch (kind) {
    case 'due':
      return {
        title: `Bill due today${unitSuffix}`,
        body: `Your bill of ${amountStr} is due today${dueSuffix}.`,
      };
    case 'overdue1':
      return {
        title: `Bill overdue${unitSuffix}`,
        body: `Your bill of ${amountStr} was due${dueSuffix}. Please pay soon to avoid late fees.`,
      };
    case 'overdue7':
      return {
        title: `Bill 7 days overdue${unitSuffix}`,
        body: `Your bill of ${amountStr} is 7 days overdue (due${dueSuffix}).`,
      };
    case 'before':
    default:
      return {
        title: `Bill due in 3 days${unitSuffix}`,
        body: `Your bill of ${amountStr} is due${dueSuffix}.`,
      };
  }
}

async function resolveUsersByIds(
  prisma: JobContext['prisma'],
  userIds: string[],
  orgId: string | null,
  allowRemovedMembership = false,
): Promise<RecipientTarget[]> {
  if (userIds.length === 0) return [];
  const membershipFilter =
    orgId === null
      ? {}
      : {
          memberships: {
            some: {
              orgId,
              status: allowRemovedMembership
                ? { in: ['active' as const, 'removed' as const] }
                : ('active' as const),
            },
          },
        };
  const users = await prisma.$tx({ orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.user.findMany({
      where: {
        id: { in: userIds },
        deletedAt: null,
        ...membershipFilter,
      },
      select: { id: true, email: true, fullName: true },
    }),
  );
  return users.map((u) => ({ userId: u.id, email: u.email, fullName: u.fullName }));
}

async function resolveLeaseTenants(
  prisma: JobContext['prisma'],
  orgId: string,
  leaseId: string,
  includeRemovedMemberships = false,
): Promise<{
  found: boolean;
  tenants: RecipientTarget[];
  unitLabel?: string;
  buildingId?: string;
  buildingName?: string;
  orgName?: string;
}> {
  const lease = await prisma.$tx({ orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.lease.findFirst({
      where: { id: leaseId, orgId },
      include: {
        org: { select: { name: true } },
        unit: {
          select: {
            label: true,
            buildingId: true,
            building: { select: { id: true, name: true } },
          },
        },
        tenants: {
          orderBy: { isPrimary: 'desc' },
          include: {
            membership: {
              select: {
                status: true,
                user: { select: { id: true, email: true, fullName: true, deletedAt: true } },
              },
            },
          },
        },
      },
    }),
  );

  if (!lease) return { found: false, tenants: [] };

  const tenants: RecipientTarget[] = [];
  for (const lt of lease.tenants) {
    if (!includeRemovedMemberships && lt.membership.status !== 'active') continue;
    if (lt.membership.user.deletedAt) continue;
    tenants.push({
      userId: lt.membership.user.id,
      email: lt.membership.user.email,
      fullName: lt.membership.user.fullName,
    });
  }

  return {
    found: true,
    tenants: dedupeRecipients(tenants),
    unitLabel: lease.unit.label,
    buildingId: lease.unit.buildingId,
    buildingName: lease.unit.building.name,
    orgName: lease.org.name,
  };
}

async function resolveStaffForBuilding(
  prisma: JobContext['prisma'],
  orgId: string,
  buildingId: string | undefined,
): Promise<RecipientTarget[]> {
  const memberships = await prisma.$tx({ orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.membership.findMany({
      where: {
        orgId,
        status: 'active',
        OR: [
          { role: 'landlord' },
          ...(buildingId
            ? [{ role: 'caretaker' as const, caretakerBuildings: { some: { buildingId } } }]
            : []),
        ],
      },
      include: {
        user: { select: { id: true, email: true, fullName: true, deletedAt: true } },
      },
    }),
  );

  const targets: RecipientTarget[] = [];
  for (const m of memberships) {
    if (m.user.deletedAt) continue;
    targets.push({
      userId: m.user.id,
      email: m.user.email,
      fullName: m.user.fullName,
      role: m.role,
      linkOverride: m.role === 'caretaker' ? '/c/payments' : '/l/payments',
    });
  }
  return dedupeRecipients(targets);
}

async function resolveDeliveryPlan(
  ctx: JobContext,
  row: ClaimedOutboxRow,
  effectiveOrgId: string | null,
  now: Date,
): Promise<DeliveryPlan | null> {
  const payload = stripDeliveryProgress(asRecord(row.payload));

  switch (row.type) {
    case 'user.verify_email': {
      const userId = asString(payload.userId) ?? null;
      let email = asString(payload.email) ?? null;
      let fullName: string | null = null;
      if (!email && userId) {
        const users = await resolveUsersByIds(ctx.prisma, [userId], null);
        email = users[0]?.email ?? null;
        fullName = users[0]?.fullName ?? null;
      }
      return {
        recipients: email ? [{ userId, email, fullName }] : [],
        title: 'Verify your email address',
        body: 'Confirm your email address to finish setting up your BasaManager account.',
        link: '/verify-email',
        emailPayload: { ...payload, email },
        socketEvents: [],
      };
    }

    case 'user.password_reset': {
      const userId = asString(payload.userId) ?? null;
      let email = asString(payload.email) ?? null;
      let fullName: string | null = null;
      if (!email && userId) {
        const users = await resolveUsersByIds(ctx.prisma, [userId], null);
        email = users[0]?.email ?? null;
        fullName = users[0]?.fullName ?? null;
      }
      return {
        recipients: email ? [{ userId, email, fullName }] : [],
        title: 'Reset your password',
        body: 'Use the link in your email to reset your BasaManager password.',
        link: '/reset-password',
        emailPayload: { ...payload, email },
        socketEvents: [],
      };
    }

    case 'user.security_alert': {
      const userId = asString(payload.userId) ?? null;
      let email = asString(payload.email) ?? null;
      let fullName: string | null = null;
      if (userId) {
        const users = await resolveUsersByIds(ctx.prisma, [userId], null);
        if (users[0]) {
          email = email ?? users[0].email;
          fullName = users[0].fullName;
        }
      }
      const recipients: RecipientTarget[] = userId || email ? [{ userId, email, fullName }] : [];
      const reason = asString(payload.reason);
      const locked = asString(payload.alert) === 'account_locked';
      return {
        recipients,
        title: locked ? 'Security alert: Account locked' : 'Security alert: Session revoked',
        body: reason ?? 'A security event occurred on your account. Recent sessions may have been revoked.',
        link: '/account',
        emailPayload: { ...payload, email },
        socketEvents: [],
      };
    }

    case 'invite.sent': {
      const email = asString(payload.email) ?? null;
      let orgName = asString(payload.orgName);
      if (effectiveOrgId) {
        const org = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.organization.findFirst({
              where: { id: effectiveOrgId },
              select: { name: true },
            }),
        );
        if (!org) {
          ctx.logger.warn(
            { outboxId: row.id, orgId: effectiveOrgId },
            'Organization not found for invite; skipping',
          );
          return null;
        }
        orgName = orgName ?? org.name;
      }
      return {
        recipients: email ? [{ userId: null, email, fullName: asString(payload.tenantName) ?? null }] : [],
        title: 'Invitation sent',
        body: 'You have been invited to join BasaManager.',
        link: '/invite',
        emailPayload: { ...payload, email, orgName },
        socketEvents: [],
      };
    }

    case 'bill.issued':
    case 'bill.reminder':
    case 'bill.late_fee': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for bill outbox message; skipping',
        );
        return null;
      }
      const billId = asString(payload.billId);
      let leaseId = asString(payload.leaseId);
      let billStatus = 'issued';
      let periodMonth = asString(payload.periodMonth);
      let dueDate = asString(payload.dueDate);
      let totalPoisha = asNumber(payload.totalPoisha) ?? 0;
      let balancePoisha = asNumber(payload.balancePoisha) ?? totalPoisha;

      if (billId) {
        const bill = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.bill.findFirst({
              where: { id: billId, orgId: effectiveOrgId },
              select: {
                id: true,
                orgId: true,
                leaseId: true,
                status: true,
                periodMonth: true,
                dueDate: true,
                totalPoisha: true,
                paidPoisha: true,
              },
            }),
        );
        if (!bill) {
          ctx.logger.warn(
            { outboxId: row.id, type: row.type, orgId: effectiveOrgId, billId },
            'Bill not found for outbox org; skipping',
          );
          return null;
        }
        leaseId = bill.leaseId;
        billStatus = bill.status;
        periodMonth = formatMonthYm(bill.periodMonth) ?? periodMonth;
        dueDate = formatDateYmd(bill.dueDate) ?? dueDate;
        totalPoisha = Number(bill.totalPoisha);
        balancePoisha = Math.max(0, Number(bill.totalPoisha - bill.paidPoisha));
      }

      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId)
        : {
            found: true,
            tenants: [] as RecipientTarget[],
            unitLabel: undefined,
            buildingId: undefined,
            buildingName: undefined,
          };
      if (leaseId && !leaseInfo.found) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, orgId: effectiveOrgId, leaseId },
          'Lease not found for bill outbox org; skipping',
        );
        return null;
      }
      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const buildingName = leaseInfo.buildingName ?? asString(payload.buildingName);
      const link = billId ? `/t/bills/${billId}` : '/t/bills';

      let title: string;
      let body: string;
      if (row.type === 'bill.issued') {
        title = `New bill issued${periodMonth ? ` (${periodMonth})` : ''}`;
        body = `Bill for ${unitLabel ?? 'your unit'}: ${formatMoney(totalPoisha)}${dueDate ? `. Due ${dueDate}` : ''}.`;
      } else if (row.type === 'bill.reminder') {
        const copy = buildReminderCopy(asString(payload.kind) ?? 'before', unitLabel, balancePoisha, dueDate);
        title = copy.title;
        body = copy.body;
      } else {
        const feePoisha = asNumber(payload.feePoisha) ?? 0;
        title = `Late fee applied${unitLabel ? ` (${unitLabel})` : ''}`;
        body = `A late fee of ${formatMoney(feePoisha)} was added${periodMonth ? ` to your ${periodMonth} bill` : ''}. Updated total: ${formatMoney(totalPoisha)}.`;
      }

      const socketRooms = [
        ...staffRooms(effectiveOrgId, leaseInfo.buildingId),
        ...leaseInfo.tenants.filter((t) => t.userId).map((t) => `user:${t.userId!}`),
      ];

      return {
        recipients: leaseInfo.tenants,
        title,
        body,
        link,
        emailPayload: {
          ...payload,
          billId,
          periodMonth,
          dueDate,
          totalPoisha,
          balancePoisha,
          unitLabel,
          buildingName,
        },
        socketEvents:
          billId && socketRooms.length > 0
            ? [
                {
                  rooms: [...new Set(socketRooms)],
                  event: 'bill:updated',
                  data: { billId, status: billStatus },
                },
              ]
            : [],
      };
    }

    case 'payment.confirmed':
    case 'payment.rejected':
    case 'payment.voided': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for payment outbox message; skipping',
        );
        return null;
      }
      const paymentId = asString(payload.paymentId);
      let leaseId = asString(payload.leaseId);
      let paymentStatus =
        row.type === 'payment.confirmed'
          ? 'confirmed'
          : row.type === 'payment.rejected'
            ? 'rejected'
            : 'void';
      let amountPoisha = asNumber(payload.amountPoisha);
      let method = asString(payload.method);
      let receiptNumber = asString(payload.receiptNumber);
      let reason = asString(payload.reason);
      let submittedBy: string | undefined;

      if (paymentId) {
        const payment = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.payment.findFirst({
              where: { id: paymentId, orgId: effectiveOrgId },
              include: {
                receipt: { select: { number: true } },
              },
            }),
        );
        if (!payment) {
          ctx.logger.warn(
            { outboxId: row.id, type: row.type, orgId: effectiveOrgId, paymentId },
            'Payment not found for outbox org; skipping',
          );
          return null;
        }
        leaseId = payment.leaseId;
        paymentStatus = payment.status;
        amountPoisha = amountPoisha ?? Number(payment.amountPoisha);
        method = method ?? payment.method;
        receiptNumber = receiptNumber ?? payment.receipt?.number;
        reason = reason ?? payment.rejectedReason ?? payment.voidReason ?? undefined;
        submittedBy = payment.submittedBy;
      }

      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId)
        : { found: true, tenants: [] as RecipientTarget[], unitLabel: undefined, buildingId: undefined };
      if (leaseId && !leaseInfo.found) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, orgId: effectiveOrgId, leaseId },
          'Lease not found for payment outbox org; skipping',
        );
        return null;
      }
      let recipients = leaseInfo.tenants;
      if (recipients.length === 0 && submittedBy) {
        recipients = await resolveUsersByIds(ctx.prisma, [submittedBy], effectiveOrgId);
      }

      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const amountLabel = amountPoisha !== undefined ? formatMoney(amountPoisha) : '';
      let title: string;
      let body: string;
      const link = '/t/bills';

      if (row.type === 'payment.confirmed') {
        title = `Payment confirmed${amountLabel ? ` (${amountLabel})` : ''}`;
        body = `Your ${method ?? 'rent'} payment${receiptNumber ? ` (Receipt ${receiptNumber})` : ''} was confirmed.`;
      } else if (row.type === 'payment.rejected') {
        title = 'Payment claim rejected';
        body = `Your ${method ?? 'payment'} claim${amountLabel ? ` of ${amountLabel}` : ''} was rejected${reason ? `: ${reason}` : '.'}`;
      } else {
        title = `Payment voided${amountLabel ? ` (${amountLabel})` : ''}`;
        body = `A payment${amountLabel ? ` of ${amountLabel}` : ''}${unitLabel ? ` for ${unitLabel}` : ''} was voided${reason ? `: ${reason}` : '.'}`;
      }

      const socketRooms = [
        ...staffRooms(effectiveOrgId, leaseInfo.buildingId),
        ...recipients.filter((r) => r.userId).map((r) => `user:${r.userId!}`),
      ];

      return {
        recipients,
        title,
        body,
        link,
        emailPayload: {
          ...payload,
          amountPoisha,
          method,
          receiptNumber,
          reason,
          unitLabel,
        },
        socketEvents:
          paymentId && socketRooms.length > 0
            ? [
                {
                  rooms: [...new Set(socketRooms)],
                  event: 'payment:updated',
                  data: { paymentId, status: paymentStatus },
                },
              ]
            : [],
      };
    }

    case 'payment.claim_submitted': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for payment claim outbox message; skipping',
        );
        return null;
      }
      const paymentId = asString(payload.paymentId);
      const leaseId = asString(payload.leaseId);
      const amountPoisha = asNumber(payload.amountPoisha);
      const method = asString(payload.method);
      const reference = asString(payload.reference);
      const paidOn = asString(payload.paidOn);
      const submittedBy = asString(payload.submittedBy);

      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId)
        : {
            found: true,
            tenants: [] as RecipientTarget[],
            unitLabel: undefined,
            buildingId: undefined,
            buildingName: undefined,
          };
      if (leaseId && !leaseInfo.found) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, orgId: effectiveOrgId, leaseId },
          'Lease not found for payment claim outbox org; skipping',
        );
        return null;
      }

      const staffRecipients = await resolveStaffForBuilding(ctx.prisma, effectiveOrgId, leaseInfo.buildingId);

      let tenantName = asString(payload.tenantName);
      if (!tenantName && submittedBy) {
        const submitters = await resolveUsersByIds(ctx.prisma, [submittedBy], effectiveOrgId);
        tenantName = submitters[0]?.fullName ?? undefined;
      }
      tenantName = tenantName ?? leaseInfo.tenants[0]?.fullName ?? 'Tenant';

      const amountLabel = amountPoisha !== undefined ? formatMoney(amountPoisha) : '';
      const unitInfo = leaseInfo.unitLabel ? ` (${leaseInfo.unitLabel})` : '';
      const title = `New payment claim${amountLabel ? ` (${amountLabel})` : ''}`;
      const body = `${tenantName}${unitInfo} submitted a ${method ?? 'manual'} payment claim${amountLabel ? ` of ${amountLabel}` : ''}${reference ? ` (Ref: ${reference})` : ''}.`;

      const socketRooms = [
        ...staffRooms(effectiveOrgId, leaseInfo.buildingId),
        ...leaseInfo.tenants.filter((t) => t.userId).map((t) => `user:${t.userId!}`),
      ];

      return {
        recipients: staffRecipients,
        title,
        body,
        link: '/l/payments',
        emailPayload: {
          ...payload,
          tenantName,
          unitLabel: leaseInfo.unitLabel,
          buildingName: leaseInfo.buildingName,
          amountPoisha,
          method,
          reference,
          paidOn,
        },
        socketEvents:
          paymentId && socketRooms.length > 0
            ? [
                {
                  rooms: [...new Set(socketRooms)],
                  event: 'payment:updated',
                  data: { paymentId, status: 'pending_claim' },
                },
              ]
            : [],
      };
    }

    case 'payment.flagged': {
      // Money the API could not record (an SSLCommerz payment after move-out, #53): only the landlord can refund it.
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for payment.flagged outbox message; skipping',
        );
        return null;
      }
      const leaseId = asString(payload.leaseId);
      const amountPoisha = asNumber(payload.amountPoisha);
      const tranId = asString(payload.tranId);
      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId, true)
        : { found: true, tenants: [] as RecipientTarget[], unitLabel: undefined };
      const landlords = (await resolveStaffForBuilding(ctx.prisma, effectiveOrgId, undefined)).filter(
        (r) => r.role === 'landlord',
      );
      const unitInfo = leaseInfo.unitLabel ? ` for ${leaseInfo.unitLabel}` : '';
      const amountLabel = amountPoisha !== undefined ? formatMoney(amountPoisha) : 'An online payment';
      const title = asString(payload.title) ?? 'Online payment received after move-out';
      const body =
        asString(payload.body) ??
        `${amountLabel}${unitInfo}${tranId ? ` (${tranId})` : ''} arrived after the lease ended and was not recorded. Refund it in SSLCommerz.`;
      const link = asString(payload.link) ?? (leaseId ? `/l/leases/${leaseId}` : '/l/payments');
      return {
        // The staff resolver sets /l/payments as the link override; this alert points at the lease.
        recipients: landlords.map((r) => ({ ...r, linkOverride: link })),
        title,
        body,
        link,
        emailPayload: { ...payload, title, body, unitLabel: leaseInfo.unitLabel, amountPoisha, tranId },
        socketEvents: [],
      };
    }

    case 'maintenance.created':
    case 'maintenance.updated': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for maintenance outbox message; skipping',
        );
        return null;
      }
      const requestId = asString(payload.requestId);
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      let buildingId = asString(payload.buildingId);
      let unitLabel = asString(payload.unitLabel);
      let reqTitle = asString(payload.title);
      let reqStatus = asString(payload.status);
      let createdBy = asString(payload.createdBy);
      let assigneeUserId: string | undefined;

      if (requestId) {
        const req = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.maintenanceRequest.findFirst({
              where: { id: requestId, orgId: effectiveOrgId },
              include: {
                unit: { select: { label: true } },
                assignee: { select: { userId: true } },
              },
            }),
        );
        if (!req) {
          ctx.logger.warn(
            { outboxId: row.id, type: row.type, orgId: effectiveOrgId, requestId },
            'Maintenance request not found for outbox org; skipping',
          );
          return null;
        }
        buildingId = buildingId ?? req.buildingId;
        unitLabel = unitLabel ?? req.unit.label;
        reqTitle = reqTitle ?? req.title;
        reqStatus = reqStatus ?? req.status;
        createdBy = createdBy ?? req.createdBy;
        assigneeUserId = req.assignee?.userId;
      }

      const maintenanceStaffLink = (role: string | undefined): string =>
        `${role === 'caretaker' ? '/c' : '/l'}/maintenance${requestId ? `?request=${requestId}` : ''}`;

      let recipients: RecipientTarget[];
      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds, effectiveOrgId);
      } else if (row.type === 'maintenance.created') {
        recipients = await resolveStaffForBuilding(ctx.prisma, effectiveOrgId, buildingId);
        recipients = recipients.map((r) => ({ ...r, linkOverride: maintenanceStaffLink(r.role) }));
      } else {
        const ids = [createdBy, assigneeUserId].filter((v): v is string => Boolean(v));
        recipients = await resolveUsersByIds(ctx.prisma, ids, effectiveOrgId);
      }

      if (explicitUserIds.length > 0 || row.type !== 'maintenance.created') {
        const userIds = recipients.map((r) => r.userId).filter((id): id is string => Boolean(id));
        if (userIds.length > 0) {
          const memberships = await ctx.prisma.$tx(
            { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
            async (tx) =>
              tx.membership.findMany({
                where: { orgId: effectiveOrgId, userId: { in: userIds }, status: 'active' },
                select: { userId: true, role: true },
              }),
          );
          if (Array.isArray(memberships) && memberships.length > 0) {
            const roleByUserId = new Map(memberships.map((m) => [m.userId, m.role]));
            recipients = recipients.map((r) => {
              const role = r.role ?? (r.userId ? roleByUserId.get(r.userId) : undefined);
              if (role === 'caretaker' || role === 'landlord') {
                return { ...r, linkOverride: maintenanceStaffLink(role) };
              }
              return r;
            });
          }
        }
      }

      const title =
        row.type === 'maintenance.created'
          ? `New maintenance request: ${reqTitle ?? 'Issue reported'}`
          : `Maintenance updated: ${reqTitle ?? 'Request'}`;
      const body =
        asString(payload.body) ??
        (row.type === 'maintenance.created'
          ? `New request${unitLabel ? ` for ${unitLabel}` : ''}: ${reqTitle ?? 'Please review.'}`
          : `Status is now ${reqStatus ?? 'updated'}.`);
      const link =
        asString(payload.link) ?? (row.type === 'maintenance.created' ? '/l/maintenance' : '/t/requests');

      return {
        recipients,
        title,
        body,
        link,
        emailPayload: { ...payload, title, body, link, unitLabel },
        socketEvents: [],
      };
    }

    case 'notice.posted': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for notice outbox message; skipping',
        );
        return null;
      }
      const noticeId = asString(payload.noticeId);
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      let buildingId = asString(payload.buildingId);
      let noticeTitle = asString(payload.title);
      let noticeBody = asString(payload.body);
      let buildingName = asString(payload.buildingName);

      if (noticeId) {
        const notice = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.notice.findFirst({
              where: { id: noticeId, orgId: effectiveOrgId, deletedAt: null },
              include: { building: { select: { name: true } } },
            }),
        );
        if (!notice) {
          ctx.logger.warn(
            { outboxId: row.id, type: row.type, orgId: effectiveOrgId, noticeId },
            'Notice not found or deleted for outbox org; skipping',
          );
          return null;
        }
        if (notice.expiresAt && notice.expiresAt.getTime() <= now.getTime()) {
          ctx.logger.info(
            { outboxId: row.id, type: row.type, orgId: effectiveOrgId, noticeId },
            'Notice expired before delivery; skipping',
          );
          return null;
        }
        buildingId = buildingId ?? notice.buildingId;
        noticeTitle = notice.title ?? noticeTitle;
        noticeBody = notice.body ?? noticeBody;
        buildingName = buildingName ?? notice.building.name;
      }

      let recipients: RecipientTarget[];
      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds, effectiveOrgId);
      } else if (buildingId) {
        const buildingTargets = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            const activeLeases = await tx.lease.findMany({
              where: {
                orgId: effectiveOrgId,
                status: { in: ['active', 'notice'] },
                unit: { buildingId },
              },
              include: {
                tenants: {
                  include: {
                    membership: {
                      select: {
                        status: true,
                        user: { select: { id: true, email: true, fullName: true, deletedAt: true } },
                      },
                    },
                  },
                },
              },
            });
            const targets: RecipientTarget[] = [];
            for (const l of activeLeases) {
              for (const lt of l.tenants) {
                if (lt.membership.status === 'active' && !lt.membership.user.deletedAt) {
                  targets.push({
                    userId: lt.membership.user.id,
                    email: lt.membership.user.email,
                    fullName: lt.membership.user.fullName,
                  });
                }
              }
            }
            return targets;
          },
        );
        recipients = dedupeRecipients(buildingTargets);
      } else {
        recipients = [];
      }

      const title = noticeTitle ? `Notice: ${noticeTitle}` : 'New building notice';
      const body = noticeBody
        ? noticeBody.length > 160
          ? `${noticeBody.slice(0, 157)}...`
          : noticeBody
        : `A new notice was posted${buildingName ? ` for ${buildingName}` : ''}.`;

      return {
        recipients,
        title,
        body,
        link: asString(payload.link) ?? '/t/notices',
        emailPayload: { ...payload, title, body, buildingName },
        socketEvents: [],
      };
    }

    case 'lease.ended': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for lease.ended outbox message; skipping',
        );
        return null;
      }
      const leaseId = asString(payload.leaseId);
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId, true)
        : { found: true, tenants: [] as RecipientTarget[], unitLabel: undefined };
      if (leaseId && !leaseInfo.found) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, orgId: effectiveOrgId, leaseId },
          'Lease not found for lease.ended outbox org; skipping',
        );
        return null;
      }
      const recipients =
        explicitUserIds.length > 0
          ? await resolveUsersByIds(ctx.prisma, explicitUserIds, effectiveOrgId, true)
          : leaseInfo.tenants;
      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const title = `Lease ended${unitLabel ? ` (${unitLabel})` : ''}`;
      const body = asString(payload.body) ?? `Your lease${unitLabel ? ` for ${unitLabel}` : ''} has ended.`;

      return {
        recipients,
        title,
        body,
        // Former tenants have lost their membership, so the account page is what they can still open.
        link: asString(payload.link) ?? '/account',
        emailPayload: { ...payload, title, body, unitLabel },
        socketEvents: [],
      };
    }

    case 'org.suspended': {
      const reason = asString(payload.reason);
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const singleUserId = asString(payload.userId);
      let orgName = asString(payload.orgName);
      let recipients: RecipientTarget[] = [];

      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds, effectiveOrgId);
      } else if (singleUserId) {
        recipients = await resolveUsersByIds(ctx.prisma, [singleUserId], effectiveOrgId);
      } else if (effectiveOrgId) {
        const orgData = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            const org = await tx.organization.findFirst({
              where: { id: effectiveOrgId },
              select: { name: true },
            });
            const landlord = await tx.membership.findFirst({
              where: { orgId: effectiveOrgId, role: 'landlord', status: 'active' },
              include: {
                user: { select: { id: true, email: true, fullName: true, deletedAt: true } },
              },
            });
            return { org, landlord };
          },
        );
        orgName = orgName ?? orgData.org?.name;
        if (orgData.landlord && !orgData.landlord.user.deletedAt) {
          recipients = [
            {
              userId: orgData.landlord.user.id,
              email: orgData.landlord.user.email,
              fullName: orgData.landlord.user.fullName,
            },
          ];
        }
      }

      if (recipients.length === 0 && asString(payload.email)) {
        recipients = [{ userId: null, email: asString(payload.email)!, fullName: null }];
      }

      const displayOrg = orgName ?? 'Your organization';
      const title = `${displayOrg} suspended`;
      const body = `${displayOrg} has been suspended${reason ? `: ${reason}` : '.'}`;

      return {
        recipients,
        title,
        body,
        link: asString(payload.link) ?? '/l/settings',
        emailPayload: { ...payload, orgName: displayOrg, reason, title, body },
        socketEvents: [],
      };
    }

    case 'statement.monthly': {
      if (!effectiveOrgId) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type },
          'Missing orgId for statement.monthly outbox message; skipping',
        );
        return null;
      }
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const singleUserId = asString(payload.userId);
      const periodMonth = asString(payload.month) ?? asString(payload.periodMonth);
      const buildingName = asString(payload.buildingName);
      let recipients: RecipientTarget[] = [];

      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds, effectiveOrgId);
      } else if (singleUserId) {
        recipients = await resolveUsersByIds(ctx.prisma, [singleUserId], effectiveOrgId);
      } else {
        const landlord = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.membership.findFirst({
              where: { orgId: effectiveOrgId, role: 'landlord', status: 'active' },
              include: {
                user: { select: { id: true, email: true, fullName: true, deletedAt: true } },
              },
            }),
        );
        if (landlord && !landlord.user.deletedAt) {
          recipients = [
            {
              userId: landlord.user.id,
              email: landlord.user.email,
              fullName: landlord.user.fullName,
            },
          ];
        }
      }

      const title = `Monthly statement ready${periodMonth ? ` (${periodMonth})` : ''}`;
      const body =
        asString(payload.body) ??
        `Your monthly financial statement${buildingName ? ` for ${buildingName}` : ''} is ready.`;

      return {
        recipients,
        title,
        body,
        link: asString(payload.link) ?? '/l',
        emailPayload: { ...payload, periodMonth, buildingName, title, body },
        socketEvents: [],
      };
    }

    default: {
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const singleUserId = asString(payload.userId);
      const ids = explicitUserIds.length > 0 ? explicitUserIds : singleUserId ? [singleUserId] : [];
      const recipients =
        ids.length > 0
          ? await resolveUsersByIds(ctx.prisma, ids, effectiveOrgId)
          : asString(payload.email)
            ? [{ userId: null, email: asString(payload.email)!, fullName: null }]
            : [];
      return {
        recipients,
        title: asString(payload.title) ?? row.type,
        body: asString(payload.body) ?? '',
        link: asString(payload.link) ?? '/',
        emailPayload: payload,
        socketEvents: [],
      };
    }
  }
}

async function persistDeliveryProgressCas(
  prisma: JobContext['prisma'],
  row: ClaimedOutboxRow,
  payloadObj: Record<string, unknown>,
  progress: DeliveryProgress,
): Promise<void> {
  const res = await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.outboxMessage.updateMany({
      where: lockWhere(row),
      data: { payload: withDeliveryProgress(payloadObj, progress) },
    }),
  );
  if (res.count === 0) {
    throw new OutboxLockLostError(row.id);
  }
}

async function markOutboxDoneCas(
  prisma: JobContext['prisma'],
  row: ClaimedOutboxRow,
  logger: JobContext['logger'],
  payloadOverride?: JsonObject,
): Promise<boolean> {
  const res = await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.outboxMessage.updateMany({
      where: lockWhere(row),
      data: {
        status: 'done',
        lockedAt: null,
        lastError: null,
        ...(payloadOverride ? { payload: payloadOverride } : {}),
      },
    }),
  );
  if (res.count === 0) {
    logger.warn(
      { outboxId: row.id, type: row.type, lockedAt: row.lockedAt?.toISOString() ?? null },
      'Outbox lock lost before marking done',
    );
    return false;
  }
  return true;
}

export async function runDeliverOutbox(
  ctx: JobContext,
  deps?: DeliverOutboxDeps,
): Promise<DeliverOutboxStats> {
  const explicitNow = deps?.now ?? ctx.now;
  const nowFn = explicitNow ?? (() => new Date());
  const effectiveNow = explicitNow ? explicitNow() : null;
  const staleCutoff = effectiveNow ? new Date(effectiveNow.getTime() - STALE_LOCK_MS) : null;
  const emailSender = resolveEmailSender(ctx, deps);
  const pushSender = resolvePushSender(ctx, deps);
  const emitter = resolveEmitter(ctx, deps);
  const appUrl = ctx.env?.APP_URL || DEFAULT_APP_URL;
  const mailFrom = ctx.env?.MAIL_FROM || DEFAULT_MAIL_FROM;

  const claimed = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      // Recover stale processing locks older than 5 minutes and count the lost attempt
      await tx.$executeRaw`
        UPDATE outbox
        SET attempts = attempts + 1,
            status = CASE
              WHEN attempts + 1 >= ${MAX_OUTBOX_ATTEMPTS} THEN 'failed'::outbox_status
              ELSE 'pending'::outbox_status
            END,
            locked_at = NULL,
            last_error = COALESCE(last_error, 'Worker lock expired'),
            updated_at = COALESCE(${effectiveNow}::timestamptz, date_trunc('milliseconds', now()))
        WHERE status = 'processing'
          AND locked_at < COALESCE(${staleCutoff}::timestamptz, now() - interval '5 minutes')
      `;

      return tx.$queryRaw<ClaimedOutboxRow[]>`
        WITH claimed AS (
          SELECT id
          FROM outbox
          WHERE status = 'pending'
            AND type <> 'pdf.render'
            AND next_attempt_at <= COALESCE(${effectiveNow}::timestamptz, now())
          ORDER BY created_at ASC
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox o
        SET status = 'processing',
            locked_at = COALESCE(${effectiveNow}::timestamptz, date_trunc('milliseconds', now())),
            updated_at = COALESCE(${effectiveNow}::timestamptz, date_trunc('milliseconds', now()))
        FROM claimed
        WHERE o.id = claimed.id
        RETURNING
          o.id,
          o.org_id AS "orgId",
          o.type,
          o.payload,
          o.status::text AS "status",
          o.attempts,
          o.next_attempt_at AS "nextAttemptAt",
          o.last_error AS "lastError",
          o.locked_at AS "lockedAt",
          o.created_at AS "createdAt"
      `;
    },
  );

  claimed.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const stats: DeliverOutboxStats = {
    claimed: claimed.length,
    delivered: 0,
    skipped: 0,
    retried: 0,
    failed: 0,
  };

  for (const claimedRow of claimed) {
    let row = claimedRow;
    if (row.type === 'pdf.render') {
      stats.skipped++;
      continue;
    }

    try {
      // Refresh this row's lock token right as processing begins so slow batches don't trip 5-min stale recovery
      const refreshedLockAt = explicitNow ? explicitNow() : new Date();
      const refreshCas = await ctx.prisma.$tx(
        { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) =>
          tx.outboxMessage.updateMany({
            where: lockWhere(row),
            data: { lockedAt: refreshedLockAt },
          }),
      );
      if (refreshCas.count === 0) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, lockedAt: row.lockedAt?.toISOString() ?? null },
          'Outbox lock lost before processing row; skipping',
        );
        continue;
      }
      row = { ...row, lockedAt: refreshedLockAt };

      const payloadObj = asRecord(row.payload);
      const effectiveOrgId = row.orgId ?? asString(payloadObj.orgId) ?? null;

      if (effectiveOrgId && row.type !== 'org.suspended') {
        const org = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.organization.findFirst({
              where: { id: effectiveOrgId },
              select: { status: true },
            }),
        );
        if (!org || org.status === 'suspended') {
          if (await markOutboxDoneCas(ctx.prisma, row, ctx.logger)) {
            stats.skipped++;
          }
          continue;
        }
      }

      const plan = await resolveDeliveryPlan(ctx, row, effectiveOrgId, nowFn());
      if (!plan) {
        if (await markOutboxDoneCas(ctx.prisma, row, ctx.logger)) {
          stats.skipped++;
        }
        continue;
      }

      let progress = readDeliveryProgress(payloadObj);

      const recipientPlans: Array<{
        recipient: RecipientTarget;
        link: string;
        inAppEnabled: boolean;
        emailEnabled: boolean;
        pushEnabled: boolean;
      }> = [];

      for (const recipient of plan.recipients) {
        const link = recipient.linkOverride ?? plan.link;

        let inAppEnabled = false;
        let emailEnabled = true;
        let pushEnabled = false;

        if (recipient.userId) {
          const overrides = await ctx.prisma.$tx(
            { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
            async (tx) =>
              tx.notificationPreference.findMany({
                where: { userId: recipient.userId! },
              }),
          );
          const resolved = resolvePreferences(overrides);
          const pref = resolved.find((p) => p.type === (row.type as NotificationType));
          if (pref) {
            inAppEnabled = pref.inApp;
            emailEnabled = pref.email;
            pushEnabled = pref.push;
          }
        }

        recipientPlans.push({
          recipient,
          link,
          inAppEnabled,
          emailEnabled,
          pushEnabled,
        });
      }

      // 1) Persist in-app notifications first and atomically with a CAS progress checkpoint
      //    so email/push failures never block in-app rows and retries never duplicate them.
      const pendingInApp = recipientPlans
        .filter(
          (item): item is typeof item & { recipient: RecipientTarget & { userId: string } } =>
            item.inAppEnabled &&
            Boolean(item.recipient.userId) &&
            !progress.inAppUserIds.includes(item.recipient.userId!),
        )
        .map((item) => ({
          userId: item.recipient.userId,
          title: plan.title,
          body: plan.body,
          link: item.link,
        }));

      const wasSocketEmitted = progress.socketEmitted;
      const needsInAppTx = pendingInApp.length > 0 || (plan.socketEvents.length > 0 && !wasSocketEmitted);

      let createdNotifs: Array<{ id: string; userId: string; title: string; link: string }> = [];
      if (needsInAppTx) {
        const nextProgress: DeliveryProgress = {
          ...progress,
          inAppUserIds: [...new Set([...progress.inAppUserIds, ...pendingInApp.map((i) => i.userId)])],
          socketEmitted: true,
        };

        createdNotifs = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            const cas = await tx.outboxMessage.updateMany({
              where: lockWhere(row),
              data: { payload: withDeliveryProgress(payloadObj, nextProgress) },
            });
            if (cas.count === 0) {
              throw new OutboxLockLostError(row.id);
            }

            const created: Array<{ id: string; userId: string; title: string; link: string }> = [];
            for (const item of pendingInApp) {
              const notif = await tx.notification.create({
                data: {
                  orgId: effectiveOrgId,
                  userId: item.userId,
                  type: row.type,
                  title: item.title,
                  body: item.body,
                  link: item.link,
                },
                select: { id: true, userId: true, title: true, link: true },
              });
              created.push({
                id: notif.id,
                userId: notif.userId,
                title: notif.title,
                link: notif.link ?? item.link,
              });
            }
            return created;
          },
        );
        progress = nextProgress;
      }

      if (emitter) {
        try {
          for (const notif of createdNotifs) {
            emitter.to(`user:${notif.userId}`).emit('notification:new', {
              id: notif.id,
              type: row.type,
              title: notif.title,
              link: notif.link,
            });
          }
          if (!wasSocketEmitted) {
            for (const broadcast of plan.socketEvents) {
              // One emit to all rooms so a socket in several of them (user + staff rooms) hears it once (#46).
              emitter.to(broadcast.rooms).emit(broadcast.event, broadcast.data);
            }
          }
        } catch (emitErr) {
          ctx.logger.warn(
            { outboxId: row.id, type: row.type, errMessage: sanitizeOutboxError(emitErr) },
            'Socket emit failed; continuing',
          );
        }
      }

      // 2) Send email (resumable per recipient) and best-effort push (per subscription)
      const emailErrors: unknown[] = [];
      let pushProgressDirty = false;

      for (const item of recipientPlans) {
        const { recipient, link, emailEnabled, pushEnabled } = item;

        if (emailEnabled && recipient.email && emailSender) {
          const emailKey = recipientEmailKey(recipient);
          if (emailKey && !progress.emailKeys.includes(emailKey)) {
            try {
              const renderOutboxEmail = await getRenderOutboxEmail();
              const rendered = await renderOutboxEmail(
                row.type,
                {
                  ...plan.emailPayload,
                  email: recipient.email,
                  recipientName: recipient.fullName ?? undefined,
                  link,
                },
                appUrl,
              );
              if (rendered) {
                await emailSender.sendMail({
                  from: mailFrom,
                  to: rendered.to,
                  subject: rendered.subject,
                  html: rendered.html,
                  text: rendered.text,
                });
              }
              progress = {
                ...progress,
                emailKeys: [...progress.emailKeys, emailKey],
              };
              await persistDeliveryProgressCas(ctx.prisma, row, payloadObj, progress);
            } catch (emailErr) {
              if (emailErr instanceof OutboxLockLostError) {
                throw emailErr;
              }
              emailErrors.push(emailErr);
            }
          }
        }

        if (pushEnabled && recipient.userId && pushSender) {
          const subscriptions = await ctx.prisma.$tx(
            { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
            async (tx) =>
              tx.pushSubscription.findMany({
                where: { userId: recipient.userId! },
              }),
          );

          const pushPayload = JSON.stringify({
            title: plan.title,
            body: plan.body,
            link,
            type: row.type,
          });

          for (const sub of subscriptions) {
            if (progress.pushKeys.includes(sub.id)) {
              continue;
            }
            try {
              await pushSender.sendNotification(
                {
                  endpoint: sub.endpoint,
                  keys: { p256dh: sub.p256dh, auth: sub.auth },
                },
                pushPayload,
              );
              await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
                await tx.pushSubscription.update({
                  where: { id: sub.id },
                  data: { lastSuccessAt: nowFn() },
                });
              });
              progress = {
                ...progress,
                pushKeys: [...progress.pushKeys, sub.id],
              };
              pushProgressDirty = true;
            } catch (pushErr) {
              const statusCode = getHttpStatusCode(pushErr);
              if (statusCode === 404 || statusCode === 410) {
                await ctx.prisma.$tx(
                  { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
                  async (tx) => {
                    await tx.pushSubscription.deleteMany({ where: { id: sub.id } });
                  },
                );
                ctx.logger.info(
                  { subscriptionId: sub.id, userId: recipient.userId, statusCode },
                  'Deleted expired push subscription',
                );
              } else {
                ctx.logger.warn(
                  {
                    outboxId: row.id,
                    subscriptionId: sub.id,
                    userId: recipient.userId,
                    statusCode: statusCode ?? null,
                  },
                  'Push notification delivery failed; continuing',
                );
              }
            }
          }
        }
      }

      if (emailErrors.length > 0) {
        if (pushProgressDirty) {
          await persistDeliveryProgressCas(ctx.prisma, row, payloadObj, progress);
        }
        throw emailErrors[0];
      }

      const markedDone = await markOutboxDoneCas(
        ctx.prisma,
        row,
        ctx.logger,
        pushProgressDirty ? withDeliveryProgress(payloadObj, progress) : undefined,
      );
      if (markedDone) {
        stats.delivered++;
      }
    } catch (err) {
      if (err instanceof OutboxLockLostError) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, lockedAt: row.lockedAt?.toISOString() ?? null },
          'Outbox lock lost during delivery; skipping retry update',
        );
        continue;
      }

      const nextAttempts = row.attempts + 1;
      const lastError = sanitizeOutboxError(err);
      const isFinalFailure = nextAttempts >= MAX_OUTBOX_ATTEMPTS;
      const errorNow = nowFn();
      const backoffMs = BACKOFF_MS[row.attempts] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 43_200_000;
      const nextAttemptAt = new Date(errorNow.getTime() + backoffMs);

      const casRes = await ctx.prisma.$tx(
        { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) =>
          tx.outboxMessage.updateMany({
            where: lockWhere(row),
            data: isFinalFailure
              ? {
                  status: 'failed',
                  attempts: nextAttempts,
                  lockedAt: null,
                  lastError,
                }
              : {
                  status: 'pending',
                  attempts: nextAttempts,
                  nextAttemptAt,
                  lockedAt: null,
                  lastError,
                },
          }),
      );

      if (casRes.count === 0) {
        ctx.logger.warn(
          { outboxId: row.id, type: row.type, lockedAt: row.lockedAt?.toISOString() ?? null },
          'Outbox lock lost before recording failure; skipping stats update',
        );
        continue;
      }

      ctx.logger.error(
        {
          outboxId: row.id,
          type: row.type,
          attempts: nextAttempts,
          status: isFinalFailure ? 'failed' : 'pending',
          errMessage: lastError,
        },
        'Outbox delivery failed',
      );

      if (isFinalFailure) {
        stats.failed++;
      } else {
        stats.retried++;
      }
    }
  }

  return stats;
}

export const deliverOutboxJob: Job = {
  name: 'deliverOutbox',
  // Every 15 seconds
  schedule: '*/15 * * * * *',
  ttlMs: 30_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, deliverOutboxJob.name, deliverOutboxJob.ttlMs, async () => {
      const stats = await runDeliverOutbox(ctx);
      if (stats.claimed > 0) {
        ctx.logger.info(stats, 'deliverOutbox batch completed');
      }
    });
  },
};
