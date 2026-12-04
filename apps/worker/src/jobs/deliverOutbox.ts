import nodemailer from 'nodemailer';
import * as webpush from 'web-push';
import { Emitter } from '@socket.io/redis-emitter';
import { tsImport } from 'tsx/esm/api';
import { resolvePreferences, type NotificationType } from '@bm/shared';
import type { Job, JobContext } from './index.js';
import { withJobLock } from '../lib/jobLock.js';
import { formatTaka } from '../pdf/receipt.template.js';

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
export const PRE_V11_CUTOVER = new Date('2026-12-04T00:00:00Z');

const PRE_V11_AUTH_TYPES = new Set([
  'user.verify_email',
  'user.password_reset',
  'user.security_alert',
  'invite.sent',
]);

const STALE_LOCK_MS = 5 * 60_000;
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

export interface SocketEmitter {
  to(room: string): {
    emit(event: string, data: unknown): unknown;
  };
}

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

export function sanitizeOutboxError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = raw
    .replace(/(\b(?:token|key|secret|password|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(smtps?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
  return redacted.length > 500 ? `${redacted.slice(0, 497)}...` : redacted;
}

function resolveEmailSender(ctx: JobContext, deps?: DeliverOutboxDeps): EmailSender | null {
  if (deps && 'emailSender' in deps) {
    return deps.emailSender ?? null;
  }
  const smtpUrl = ctx.env?.SMTP_URL;
  if (!smtpUrl) return null;
  const transporter = nodemailer.createTransport(smtpUrl);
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
    sendNotification: (sub, payload) => webpush.sendNotification(sub, payload),
  };
}

function resolveEmitter(ctx: JobContext, deps?: DeliverOutboxDeps): SocketEmitter | null {
  if (deps && 'emitter' in deps) {
    return deps.emitter ?? null;
  }
  if (!ctx.redis) return null;
  return new Emitter(ctx.redis) as unknown as SocketEmitter;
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
  const amountStr = formatTaka(balancePoisha);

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
): Promise<RecipientTarget[]> {
  if (userIds.length === 0) return [];
  const users = await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.user.findMany({
      where: { id: { in: userIds }, deletedAt: null },
      select: { id: true, email: true, fullName: true },
    }),
  );
  return users.map((u) => ({ userId: u.id, email: u.email, fullName: u.fullName }));
}

async function resolveLeaseTenants(
  prisma: JobContext['prisma'],
  orgId: string | null,
  leaseId: string,
  includeRemovedMemberships = false,
): Promise<{
  tenants: RecipientTarget[];
  unitLabel?: string;
  buildingId?: string;
  buildingName?: string;
  orgName?: string;
}> {
  const lease = await prisma.$tx({ orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.lease.findUnique({
      where: { id: leaseId },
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

  if (!lease) return { tenants: [] };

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
      linkOverride: m.role === 'caretaker' ? '/c/payments' : '/l/payments',
    });
  }
  return dedupeRecipients(targets);
}

async function resolveDeliveryPlan(
  ctx: JobContext,
  row: ClaimedOutboxRow,
  effectiveOrgId: string | null,
): Promise<DeliveryPlan> {
  const payload = asRecord(row.payload);

  switch (row.type) {
    case 'user.verify_email': {
      const userId = asString(payload.userId) ?? null;
      let email = asString(payload.email) ?? null;
      let fullName: string | null = null;
      if (!email && userId) {
        const users = await resolveUsersByIds(ctx.prisma, [userId]);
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
        const users = await resolveUsersByIds(ctx.prisma, [userId]);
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
        const users = await resolveUsersByIds(ctx.prisma, [userId]);
        if (users[0]) {
          email = email ?? users[0].email;
          fullName = users[0].fullName;
        }
      }
      const recipients: RecipientTarget[] = userId || email ? [{ userId, email, fullName }] : [];
      return {
        recipients,
        title: 'Security alert: Session revoked',
        body: 'Reuse of a rotated session token was detected. All active sessions in that family were revoked.',
        link: '/account',
        emailPayload: { ...payload, email },
        socketEvents: [],
      };
    }

    case 'invite.sent': {
      const email = asString(payload.email) ?? null;
      let orgName = asString(payload.orgName);
      if (!orgName && effectiveOrgId) {
        const org = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.organization.findUnique({
              where: { id: effectiveOrgId },
              select: { name: true },
            }),
        );
        orgName = org?.name;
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
      const billId = asString(payload.billId);
      let leaseId = asString(payload.leaseId);
      let billStatus = 'issued';
      let periodMonth = asString(payload.periodMonth);
      let dueDate = asString(payload.dueDate);
      let totalPoisha = asNumber(payload.totalPoisha) ?? 0;
      let balancePoisha = asNumber(payload.balancePoisha) ?? totalPoisha;
      let billOrgId = effectiveOrgId;

      if (billId) {
        const bill = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.bill.findUnique({
              where: { id: billId },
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
        if (bill) {
          leaseId = bill.leaseId;
          billOrgId = bill.orgId;
          billStatus = bill.status;
          periodMonth = formatMonthYm(bill.periodMonth) ?? periodMonth;
          dueDate = formatDateYmd(bill.dueDate) ?? dueDate;
          totalPoisha = Number(bill.totalPoisha);
          balancePoisha = Math.max(0, Number(bill.totalPoisha - bill.paidPoisha));
        }
      }

      const leaseInfo = leaseId ? await resolveLeaseTenants(ctx.prisma, billOrgId, leaseId) : { tenants: [] };
      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const buildingName = leaseInfo.buildingName ?? asString(payload.buildingName);
      const link = billId ? `/t/bills/${billId}` : '/t/bills';

      let title: string;
      let body: string;
      if (row.type === 'bill.issued') {
        title = `New bill issued${periodMonth ? ` (${periodMonth})` : ''}`;
        body = `Bill for ${unitLabel ?? 'your unit'}: ${formatTaka(totalPoisha)}${dueDate ? `. Due ${dueDate}` : ''}.`;
      } else if (row.type === 'bill.reminder') {
        const copy = buildReminderCopy(asString(payload.kind) ?? 'before', unitLabel, balancePoisha, dueDate);
        title = copy.title;
        body = copy.body;
      } else {
        const feePoisha = asNumber(payload.feePoisha) ?? 0;
        title = `Late fee applied${unitLabel ? ` (${unitLabel})` : ''}`;
        body = `A late fee of ${formatTaka(feePoisha)} was added${periodMonth ? ` to your ${periodMonth} bill` : ''}. Updated total: ${formatTaka(totalPoisha)}.`;
      }

      const socketRooms = [
        ...(billOrgId ? [`org:${billOrgId}`] : []),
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
      let paymentOrgId = effectiveOrgId;
      let submittedBy: string | undefined;

      if (paymentId) {
        const payment = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.payment.findUnique({
              where: { id: paymentId },
              include: {
                receipt: { select: { number: true } },
              },
            }),
        );
        if (payment) {
          leaseId = payment.leaseId;
          paymentOrgId = payment.orgId;
          paymentStatus = payment.status;
          amountPoisha = amountPoisha ?? Number(payment.amountPoisha);
          method = method ?? payment.method;
          receiptNumber = receiptNumber ?? payment.receipt?.number;
          reason = reason ?? payment.rejectedReason ?? payment.voidReason ?? undefined;
          submittedBy = payment.submittedBy;
        }
      }

      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, paymentOrgId, leaseId)
        : { tenants: [] };
      let recipients = leaseInfo.tenants;
      if (recipients.length === 0 && submittedBy) {
        recipients = await resolveUsersByIds(ctx.prisma, [submittedBy]);
      }

      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const amountLabel = amountPoisha !== undefined ? formatTaka(amountPoisha) : '';
      let title: string;
      let body: string;
      const link = row.type === 'payment.rejected' ? '/t/bills' : '/t/bills';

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
        ...(paymentOrgId ? [`org:${paymentOrgId}`] : []),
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
      const paymentId = asString(payload.paymentId);
      const leaseId = asString(payload.leaseId);
      const amountPoisha = asNumber(payload.amountPoisha);
      const method = asString(payload.method);
      const reference = asString(payload.reference);
      const paidOn = asString(payload.paidOn);
      const submittedBy = asString(payload.submittedBy);

      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId)
        : { tenants: [] };

      const staffRecipients = effectiveOrgId
        ? await resolveStaffForBuilding(ctx.prisma, effectiveOrgId, leaseInfo.buildingId)
        : [];

      let tenantName = asString(payload.tenantName);
      if (!tenantName && submittedBy) {
        const submitters = await resolveUsersByIds(ctx.prisma, [submittedBy]);
        tenantName = submitters[0]?.fullName ?? undefined;
      }
      tenantName = tenantName ?? leaseInfo.tenants[0]?.fullName ?? 'Tenant';

      const amountLabel = amountPoisha !== undefined ? formatTaka(amountPoisha) : '';
      const unitInfo = leaseInfo.unitLabel ? ` (${leaseInfo.unitLabel})` : '';
      const title = `New payment claim${amountLabel ? ` (${amountLabel})` : ''}`;
      const body = `${tenantName}${unitInfo} submitted a ${method ?? 'manual'} payment claim${amountLabel ? ` of ${amountLabel}` : ''}${reference ? ` (Ref: ${reference})` : ''}.`;

      const socketRooms = [
        ...(effectiveOrgId ? [`org:${effectiveOrgId}`] : []),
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

    case 'maintenance.created':
    case 'maintenance.updated': {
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
            tx.maintenanceRequest.findUnique({
              where: { id: requestId },
              include: {
                unit: { select: { label: true } },
                assignee: { select: { userId: true } },
              },
            }),
        );
        if (req) {
          buildingId = buildingId ?? req.buildingId;
          unitLabel = unitLabel ?? req.unit.label;
          reqTitle = reqTitle ?? req.title;
          reqStatus = reqStatus ?? req.status;
          createdBy = createdBy ?? req.createdBy;
          assigneeUserId = req.assignee?.userId;
        }
      }

      let recipients: RecipientTarget[];
      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds);
      } else if (row.type === 'maintenance.created' && effectiveOrgId) {
        recipients = await resolveStaffForBuilding(ctx.prisma, effectiveOrgId, buildingId);
        recipients = recipients.map((r) => ({ ...r, linkOverride: '/l/maintenance' }));
      } else {
        const ids = [createdBy, assigneeUserId].filter((v): v is string => Boolean(v));
        recipients = await resolveUsersByIds(ctx.prisma, ids);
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
            tx.notice.findUnique({
              where: { id: noticeId },
              include: { building: { select: { name: true } } },
            }),
        );
        if (notice) {
          buildingId = buildingId ?? notice.buildingId;
          noticeTitle = noticeTitle ?? notice.title;
          noticeBody = noticeBody ?? notice.body;
          buildingName = buildingName ?? notice.building.name;
        }
      }

      let recipients: RecipientTarget[];
      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds);
      } else if (effectiveOrgId && buildingId) {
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
        socketEvents:
          noticeId && buildingId
            ? [
                {
                  rooms: [`building:${buildingId}`],
                  event: 'notice:posted',
                  data: { noticeId },
                },
              ]
            : [],
      };
    }

    case 'lease.ended': {
      const leaseId = asString(payload.leaseId);
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const leaseInfo = leaseId
        ? await resolveLeaseTenants(ctx.prisma, effectiveOrgId, leaseId, true)
        : { tenants: [] };
      const recipients =
        explicitUserIds.length > 0 ? await resolveUsersByIds(ctx.prisma, explicitUserIds) : leaseInfo.tenants;
      const unitLabel = leaseInfo.unitLabel ?? asString(payload.unitLabel);
      const title = `Lease ended${unitLabel ? ` (${unitLabel})` : ''}`;
      const body = asString(payload.body) ?? `Your lease${unitLabel ? ` for ${unitLabel}` : ''} has ended.`;

      return {
        recipients,
        title,
        body,
        link: asString(payload.link) ?? '/t/lease',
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
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds);
      } else if (singleUserId) {
        recipients = await resolveUsersByIds(ctx.prisma, [singleUserId]);
      } else if (effectiveOrgId) {
        const orgData = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            const org = await tx.organization.findUnique({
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
      const explicitUserIds = asStringArray(payload.recipientUserIds);
      const singleUserId = asString(payload.userId);
      const periodMonth = asString(payload.month) ?? asString(payload.periodMonth);
      const buildingName = asString(payload.buildingName);
      let recipients: RecipientTarget[] = [];

      if (explicitUserIds.length > 0) {
        recipients = await resolveUsersByIds(ctx.prisma, explicitUserIds);
      } else if (singleUserId) {
        recipients = await resolveUsersByIds(ctx.prisma, [singleUserId]);
      } else if (effectiveOrgId) {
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
          ? await resolveUsersByIds(ctx.prisma, ids)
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

async function markOutboxDone(prisma: JobContext['prisma'], id: string): Promise<void> {
  await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
    await tx.outboxMessage.update({
      where: { id },
      data: {
        status: 'done',
        lockedAt: null,
        lastError: null,
      },
    });
  });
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
      // Recover stale processing locks older than 5 minutes
      await tx.$executeRaw`
        UPDATE outbox
        SET status = 'pending',
            locked_at = NULL,
            updated_at = COALESCE(${effectiveNow}::timestamptz, now())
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
            locked_at = COALESCE(${effectiveNow}::timestamptz, now()),
            updated_at = COALESCE(${effectiveNow}::timestamptz, now())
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

  for (const row of claimed) {
    if (row.type === 'pdf.render') {
      stats.skipped++;
      continue;
    }

    try {
      const createdAtMs = new Date(row.createdAt).getTime();
      if (PRE_V11_AUTH_TYPES.has(row.type) && createdAtMs < PRE_V11_CUTOVER.getTime()) {
        await markOutboxDone(ctx.prisma, row.id);
        stats.skipped++;
        continue;
      }

      const payloadObj = asRecord(row.payload);
      const effectiveOrgId = row.orgId ?? asString(payloadObj.orgId) ?? null;

      if (effectiveOrgId && row.type !== 'org.suspended') {
        const org = await ctx.prisma.$tx(
          { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) =>
            tx.organization.findUnique({
              where: { id: effectiveOrgId },
              select: { status: true },
            }),
        );
        if (org?.status === 'suspended') {
          await markOutboxDone(ctx.prisma, row.id);
          stats.skipped++;
          continue;
        }
      }

      const plan = await resolveDeliveryPlan(ctx, row, effectiveOrgId);
      const pendingInApp: Array<{
        userId: string;
        title: string;
        body: string;
        link: string;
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

        if (emailEnabled && recipient.email && emailSender) {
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
                throw pushErr;
              }
            }
          }
        }

        if (inAppEnabled && recipient.userId) {
          pendingInApp.push({
            userId: recipient.userId,
            title: plan.title,
            body: plan.body,
            link,
          });
        }
      }

      // Persist in-app notifications and mark outbox done in one transaction
      const createdNotifs = await ctx.prisma.$tx(
        { orgId: effectiveOrgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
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

          await tx.outboxMessage.update({
            where: { id: row.id },
            data: {
              status: 'done',
              lockedAt: null,
              lastError: null,
            },
          });

          return created;
        },
      );

      if (emitter) {
        for (const notif of createdNotifs) {
          emitter.to(`user:${notif.userId}`).emit('notification:new', {
            id: notif.id,
            type: row.type,
            title: notif.title,
            link: notif.link,
          });
        }
        for (const broadcast of plan.socketEvents) {
          for (const room of broadcast.rooms) {
            emitter.to(room).emit(broadcast.event, broadcast.data);
          }
        }
      }

      stats.delivered++;
    } catch (err) {
      const nextAttempts = row.attempts + 1;
      const lastError = sanitizeOutboxError(err);
      const isFinalFailure = nextAttempts >= MAX_OUTBOX_ATTEMPTS;
      const errorNow = nowFn();
      const backoffMs = BACKOFF_MS[row.attempts] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 43_200_000;
      const nextAttemptAt = new Date(errorNow.getTime() + backoffMs);

      await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
        await tx.outboxMessage.update({
          where: { id: row.id },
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
        });
      });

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
