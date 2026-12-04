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

export interface PaymentVoidedEmailProps {
  billsUrl: string;
  recipientName?: string;
  unitLabel?: string;
  amountPoisha?: number;
  receiptNumber?: string;
  reason?: string;
}

export function PaymentVoidedEmail({
  billsUrl,
  recipientName,
  unitLabel,
  amountPoisha,
  receiptNumber,
  reason,
}: PaymentVoidedEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview="A previously recorded payment was voided."
      heading="Payment voided"
      badgeText="Payment Voided"
      badgeTone="alert"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName}, ` : 'Hello, '}a payment
        {unitLabel ? ` for ${unitLabel}` : ''} has been voided and your bill balances have been recalculated.
      </Text>
      <div style={detailBoxStyle}>
        {amountPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Amount:</strong> {formatBdt(amountPoisha)}
          </Text>
        ) : null}
        {receiptNumber ? (
          <Text style={detailRowStyle}>
            <strong>Receipt Number:</strong> {receiptNumber}
          </Text>
        ) : null}
        {reason ? (
          <Text style={detailRowStyle}>
            <strong>Reason:</strong> {reason}
          </Text>
        ) : null}
      </div>
      <Button href={billsUrl} style={primaryButtonStyle}>
        View Updated Balance
      </Button>
      <Text style={mutedParagraphStyle}>Contact your landlord if you have questions about this change.</Text>
    </EmailLayout>
  );
}
