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

export interface PaymentConfirmedEmailProps {
  billsUrl: string;
  recipientName?: string;
  unitLabel?: string;
  amountPoisha?: number;
  method?: string;
  receiptNumber?: string;
}

export function PaymentConfirmedEmail({
  billsUrl,
  recipientName,
  unitLabel,
  amountPoisha,
  method,
  receiptNumber,
}: PaymentConfirmedEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview={`Payment confirmed${receiptNumber ? ` (Receipt ${receiptNumber})` : ''}.`}
      heading="Payment confirmed"
      badgeText="Confirmed"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName}, ` : 'Hello, '}
        your payment{unitLabel ? ` for ${unitLabel}` : ''} has been confirmed and applied to your account.
      </Text>
      <div style={detailBoxStyle}>
        {amountPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Amount Paid:</strong> {formatBdt(amountPoisha)}
          </Text>
        ) : null}
        {method ? (
          <Text style={detailRowStyle}>
            <strong>Method:</strong> {method}
          </Text>
        ) : null}
        {receiptNumber ? (
          <Text style={detailRowStyle}>
            <strong>Receipt Number:</strong> {receiptNumber}
          </Text>
        ) : null}
      </div>
      <Button href={billsUrl} style={primaryButtonStyle}>
        View Bills &amp; Receipt
      </Button>
      <Text style={mutedParagraphStyle}>
        You can download your PDF receipt anytime from your BasaManager bills page.
      </Text>
    </EmailLayout>
  );
}
