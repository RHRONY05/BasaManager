import * as React from 'react';
import { render, toPlainText } from '@react-email/render';
import { type NotificationType } from '@bm/shared';
import { VerifyEmail } from './VerifyEmail.js';
import { PasswordReset } from './PasswordReset.js';
import { SecurityAlert } from './SecurityAlert.js';
import { InviteEmail } from './InviteEmail.js';
import { BillIssuedEmail } from './BillIssuedEmail.js';
import { BillReminderEmail, type BillReminderKind } from './BillReminderEmail.js';
import { LateFeeEmail } from './LateFeeEmail.js';
import { PaymentClaimEmail } from './PaymentClaimEmail.js';
import { PaymentConfirmedEmail } from './PaymentConfirmedEmail.js';
import { PaymentRejectedEmail } from './PaymentRejectedEmail.js';
import { PaymentVoidedEmail } from './PaymentVoidedEmail.js';
import { GenericNotificationEmail } from './GenericNotificationEmail.js';
import { formatBdt } from './EmailLayout.js';

export interface RenderedOutboxEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  return undefined;
}

function normalizeBaseUrl(appUrl: string): string {
  return appUrl.replace(/\/+$/, '');
}

function buildAppLink(baseUrl: string, path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${normalizedPath}`;
}

function normalizeReminderKind(value: unknown): BillReminderKind {
  if (value === 'before' || value === 'due' || value === 'overdue1' || value === 'overdue7') {
    return value;
  }
  return 'before';
}

function reminderSubject(kind: BillReminderKind, periodMonth?: string): string {
  const suffix = periodMonth ? ` (${periodMonth})` : '';
  switch (kind) {
    case 'before':
      return `Reminder: Rent bill due in 3 days${suffix} — BasaManager`;
    case 'due':
      return `Reminder: Rent bill due today${suffix} — BasaManager`;
    case 'overdue1':
      return `Overdue: Rent bill past due${suffix} — BasaManager`;
    case 'overdue7':
      return `Urgent: Rent bill 7 days overdue${suffix} — BasaManager`;
    default: {
      const _exhaustive: never = kind;
      return `Reminder: Rent bill${suffix} — BasaManager (${String(_exhaustive)})`;
    }
  }
}

export async function renderOutboxEmail(
  type: string,
  payload: Record<string, unknown>,
  appUrl: string,
): Promise<RenderedOutboxEmail | null> {
  const to = asString(payload.email) ?? asString(payload.to);
  if (!to) return null;

  const baseUrl = normalizeBaseUrl(appUrl);
  const recipientName = asString(payload.recipientName);
  const unitLabel = asString(payload.unitLabel);
  const buildingName = asString(payload.buildingName);
  const periodMonth = asString(payload.periodMonth);
  const dueDate = asString(payload.dueDate);

  let subject: string;
  let element: React.ReactElement;

  switch (type as NotificationType) {
    case 'user.verify_email': {
      const token = asString(payload.token) ?? '';
      const verifyUrl = `${baseUrl}/verify-email?token=${encodeURIComponent(token)}`;
      subject = 'Verify your email address — BasaManager';
      element = React.createElement(VerifyEmail, { verifyUrl });
      break;
    }

    case 'user.password_reset': {
      const token = asString(payload.token) ?? '';
      const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
      subject = 'Reset your password — BasaManager';
      element = React.createElement(PasswordReset, { resetUrl });
      break;
    }

    case 'user.security_alert': {
      const accountUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/account');
      const locked = asString(payload.alert) === 'account_locked';
      subject = locked
        ? 'Security alert: Account locked — BasaManager'
        : 'Security alert: Session revoked — BasaManager';
      element = React.createElement(SecurityAlert, {
        accountUrl,
        kind: locked ? 'account_locked' : 'session_reuse',
      });
      break;
    }

    case 'invite.sent': {
      const token = asString(payload.token) ?? '';
      const inviteUrl = `${baseUrl}/invite/${encodeURIComponent(token)}`;
      const role = asString(payload.role);
      const orgName = asString(payload.orgName);
      const tenantName = asString(payload.tenantName);
      subject = orgName
        ? `You're invited to ${orgName} — BasaManager`
        : 'You have been invited to BasaManager';
      element = React.createElement(InviteEmail, {
        inviteUrl,
        role,
        orgName,
        tenantName,
      });
      break;
    }

    case 'bill.issued': {
      const billId = asString(payload.billId);
      const billUrl = buildAppLink(
        baseUrl,
        asString(payload.link) ?? (billId ? `/t/bills/${billId}` : '/t/bills'),
      );
      const totalPoisha = asNumber(payload.totalPoisha);
      subject = `New bill issued${periodMonth ? ` for ${periodMonth}` : ''} — BasaManager`;
      element = React.createElement(BillIssuedEmail, {
        billUrl,
        recipientName,
        unitLabel,
        buildingName,
        periodMonth,
        dueDate,
        totalPoisha,
      });
      break;
    }

    case 'bill.reminder': {
      const kind = normalizeReminderKind(payload.kind);
      const billId = asString(payload.billId);
      const billUrl = buildAppLink(
        baseUrl,
        asString(payload.link) ?? (billId ? `/t/bills/${billId}` : '/t/bills'),
      );
      const balancePoisha = asNumber(payload.balancePoisha) ?? asNumber(payload.totalPoisha);
      subject = reminderSubject(kind, periodMonth);
      element = React.createElement(BillReminderEmail, {
        billUrl,
        kind,
        recipientName,
        unitLabel,
        buildingName,
        periodMonth,
        dueDate,
        balancePoisha,
      });
      break;
    }

    case 'bill.late_fee': {
      const billId = asString(payload.billId);
      const billUrl = buildAppLink(
        baseUrl,
        asString(payload.link) ?? (billId ? `/t/bills/${billId}` : '/t/bills'),
      );
      const feePoisha = asNumber(payload.feePoisha);
      const totalPoisha = asNumber(payload.totalPoisha);
      subject =
        feePoisha !== undefined
          ? `Late fee applied (${formatBdt(feePoisha)}) — BasaManager`
          : 'Late fee applied to your bill — BasaManager';
      element = React.createElement(LateFeeEmail, {
        billUrl,
        recipientName,
        unitLabel,
        buildingName,
        periodMonth,
        feePoisha,
        totalPoisha,
      });
      break;
    }

    case 'payment.claim_submitted': {
      const paymentsUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/l/payments');
      const amountPoisha = asNumber(payload.amountPoisha);
      subject =
        amountPoisha !== undefined
          ? `New payment claim (${formatBdt(amountPoisha)}) — BasaManager`
          : 'New payment claim submitted — BasaManager';
      element = React.createElement(PaymentClaimEmail, {
        paymentsUrl,
        recipientName,
        tenantName: asString(payload.tenantName),
        unitLabel,
        buildingName,
        amountPoisha,
        method: asString(payload.method),
        reference: asString(payload.reference),
        paidOn: asString(payload.paidOn),
      });
      break;
    }

    case 'payment.confirmed': {
      const billsUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/t/bills');
      const amountPoisha = asNumber(payload.amountPoisha);
      const receiptNumber = asString(payload.receiptNumber);
      subject = receiptNumber
        ? `Payment confirmed (${receiptNumber}) — BasaManager`
        : 'Payment confirmed — BasaManager';
      element = React.createElement(PaymentConfirmedEmail, {
        billsUrl,
        recipientName,
        unitLabel,
        amountPoisha,
        method: asString(payload.method),
        receiptNumber,
      });
      break;
    }

    case 'payment.rejected': {
      const billsUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/t/bills');
      subject = 'Payment claim rejected — BasaManager';
      element = React.createElement(PaymentRejectedEmail, {
        billsUrl,
        recipientName,
        amountPoisha: asNumber(payload.amountPoisha),
        method: asString(payload.method),
        reason: asString(payload.reason),
      });
      break;
    }

    case 'payment.voided': {
      const billsUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/t/bills');
      subject = 'Payment voided — BasaManager';
      element = React.createElement(PaymentVoidedEmail, {
        billsUrl,
        recipientName,
        unitLabel,
        amountPoisha: asNumber(payload.amountPoisha),
        receiptNumber: asString(payload.receiptNumber),
        reason: asString(payload.reason),
      });
      break;
    }

    case 'maintenance.created': {
      const title = asString(payload.title) ?? 'New maintenance request';
      const body =
        asString(payload.body) ??
        `A new maintenance request${unitLabel ? ` for ${unitLabel}` : ''} has been submitted.`;
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/l/maintenance');
      subject = `${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Maintenance',
        body,
        ctaLabel: 'View Request',
        ctaUrl,
      });
      break;
    }

    case 'maintenance.updated': {
      const title = asString(payload.title) ?? 'Maintenance request updated';
      const body = asString(payload.body) ?? 'There is an update on your maintenance request.';
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/t/requests');
      subject = `${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Maintenance Update',
        body,
        ctaLabel: 'View Request',
        ctaUrl,
      });
      break;
    }

    case 'notice.posted': {
      const title = asString(payload.title) ?? 'New building notice';
      const body =
        asString(payload.body) ?? `A new notice was posted${buildingName ? ` for ${buildingName}` : ''}.`;
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/t/notices');
      subject = `${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Building Notice',
        body,
        ctaLabel: 'Read Notice',
        ctaUrl,
      });
      break;
    }

    case 'lease.ended': {
      const title = asString(payload.title) ?? `Lease ended${unitLabel ? ` (${unitLabel})` : ''}`;
      const body =
        asString(payload.body) ??
        `Your lease${unitLabel ? ` for ${unitLabel}` : ''} has ended. You can still view your payment and bill history anytime.`;
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/account');
      subject = `${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Lease Ended',
        badgeTone: 'neutral',
        body,
        ctaLabel: 'Open your account',
        ctaUrl,
      });
      break;
    }

    case 'payment.flagged': {
      const title = asString(payload.title) ?? 'Online payment received after move-out';
      const body =
        asString(payload.body) ?? 'An online payment arrived after the lease ended. Refund it in SSLCommerz.';
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/l/payments');
      subject = `Action needed: ${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Refund needed',
        badgeTone: 'alert',
        body,
        ctaLabel: 'Open the lease',
        ctaUrl,
      });
      break;
    }

    case 'org.suspended': {
      const orgName = asString(payload.orgName) ?? 'Your organization';
      const reason = asString(payload.reason);
      const title = asString(payload.title) ?? `${orgName} suspended`;
      const body =
        asString(payload.body) ??
        `${orgName} has been suspended by a platform administrator${reason ? `: ${reason}` : '.'}`;
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/l/settings');
      subject = `Account notice: ${orgName} suspended — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Organization Suspended',
        badgeTone: 'alert',
        body,
        ctaLabel: 'Open BasaManager',
        ctaUrl,
      });
      break;
    }

    case 'statement.monthly': {
      const title =
        asString(payload.title) ?? `Monthly statement ready${periodMonth ? ` (${periodMonth})` : ''}`;
      const body =
        asString(payload.body) ??
        `Your monthly financial statement${buildingName ? ` for ${buildingName}` : ''} is ready to view and download.`;
      const ctaUrl = buildAppLink(baseUrl, asString(payload.link) ?? '/l');
      subject = `${title} — BasaManager`;
      element = React.createElement(GenericNotificationEmail, {
        preview: title,
        heading: title,
        badgeText: 'Monthly Statement',
        body,
        ctaLabel: 'Open Reports',
        ctaUrl,
      });
      break;
    }

    default:
      return null;
  }

  const html = await render(element);
  const text = toPlainText(html);

  return {
    to,
    subject,
    html,
    text,
  };
}
