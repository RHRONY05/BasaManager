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

export interface BillIssuedEmailProps {
  billUrl: string;
  recipientName?: string;
  unitLabel?: string;
  buildingName?: string;
  periodMonth?: string;
  dueDate?: string;
  totalPoisha?: number;
}

export function BillIssuedEmail({
  billUrl,
  recipientName,
  unitLabel,
  buildingName,
  periodMonth,
  dueDate,
  totalPoisha,
}: BillIssuedEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview={`New bill issued${periodMonth ? ` for ${periodMonth}` : ''}.`}
      heading="New monthly bill issued"
      badgeText="Bill Issued"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName},` : 'Hello,'} a new bill has been issued
        {unitLabel ? ` for ${unitLabel}` : ''}
        {buildingName ? ` (${buildingName})` : ''}.
      </Text>
      <div style={detailBoxStyle}>
        {periodMonth ? (
          <Text style={detailRowStyle}>
            <strong>Billing Period:</strong> {periodMonth}
          </Text>
        ) : null}
        {totalPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Total Amount:</strong> {formatBdt(totalPoisha)}
          </Text>
        ) : null}
        {dueDate ? (
          <Text style={detailRowStyle}>
            <strong>Due Date:</strong> {dueDate}
          </Text>
        ) : null}
      </div>
      <Button href={billUrl} style={primaryButtonStyle}>
        View Bill &amp; Pay
      </Button>
      <Text style={mutedParagraphStyle}>
        Please settle your bill on or before the due date to avoid late fees.
      </Text>
    </EmailLayout>
  );
}
