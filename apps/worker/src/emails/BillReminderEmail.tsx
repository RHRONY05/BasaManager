import * as React from 'react';
import { Button, Text } from '@react-email/components';
import {
  EmailLayout,
  detailBoxStyle,
  detailRowStyle,
  formatBdt,
  mutedParagraphStyle,
  paragraphStyle,
  primaryButtonStyle,
} from './EmailLayout.js';

export type BillReminderKind = 'before' | 'due' | 'overdue1' | 'overdue7';

export interface BillReminderEmailProps {
  billUrl: string;
  kind: BillReminderKind;
  recipientName?: string;
  unitLabel?: string;
  buildingName?: string;
  periodMonth?: string;
  dueDate?: string;
  balancePoisha?: number;
}

const REMINDER_COPY: Record<
  BillReminderKind,
  { badge: string; heading: string; lead: string; tone: 'accent' | 'alert' }
> = {
  before: {
    badge: 'Upcoming Due Date',
    heading: 'Reminder: Bill due in 3 days',
    lead: 'This is a friendly reminder that your rent bill is due in 3 days.',
    tone: 'accent',
  },
  due: {
    badge: 'Due Today',
    heading: 'Reminder: Bill is due today',
    lead: 'Your rent bill is due today. Please complete your payment to stay up to date.',
    tone: 'accent',
  },
  overdue1: {
    badge: 'Overdue Notice',
    heading: 'Your bill is now overdue',
    lead: 'Your rent bill passed its due date yesterday. Please pay soon to avoid late fees.',
    tone: 'alert',
  },
  overdue7: {
    badge: '7 Days Overdue',
    heading: 'Urgent: Bill is 7 days overdue',
    lead: 'Your rent bill is now 7 days past due. Please submit payment as soon as possible.',
    tone: 'alert',
  },
};

export function BillReminderEmail({
  billUrl,
  kind,
  recipientName,
  unitLabel,
  buildingName,
  periodMonth,
  dueDate,
  balancePoisha,
}: BillReminderEmailProps): React.ReactElement {
  const copy = REMINDER_COPY[kind];

  return (
    <EmailLayout preview={copy.heading} heading={copy.heading} badgeText={copy.badge} badgeTone={copy.tone}>
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName}, ` : 'Hello, '}
        {copy.lead}
      </Text>
      <div style={detailBoxStyle}>
        {unitLabel ? (
          <Text style={detailRowStyle}>
            <strong>Unit:</strong> {unitLabel}
            {buildingName ? ` (${buildingName})` : ''}
          </Text>
        ) : null}
        {periodMonth ? (
          <Text style={detailRowStyle}>
            <strong>Billing Period:</strong> {periodMonth}
          </Text>
        ) : null}
        {balancePoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Remaining Due:</strong> {formatBdt(balancePoisha)}
          </Text>
        ) : null}
        {dueDate ? (
          <Text style={detailRowStyle}>
            <strong>Due Date:</strong> {dueDate}
          </Text>
        ) : null}
      </div>
      <Button href={billUrl} style={primaryButtonStyle}>
        Pay Now
      </Button>
      <Text style={mutedParagraphStyle}>
        If you have already submitted a manual payment claim, your landlord or caretaker will review it
        shortly.
      </Text>
    </EmailLayout>
  );
}
