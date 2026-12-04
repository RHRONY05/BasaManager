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

export interface PaymentRejectedEmailProps {
  billsUrl: string;
  recipientName?: string;
  amountPoisha?: number;
  method?: string;
  reason?: string;
}

export function PaymentRejectedEmail({
  billsUrl,
  recipientName,
  amountPoisha,
  method,
  reason,
}: PaymentRejectedEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview="Your payment claim was rejected."
      heading="Payment claim rejected"
      badgeText="Rejected"
      badgeTone="alert"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName}, ` : 'Hello, '}
        your submitted payment claim could not be verified and was rejected.
      </Text>
      <div style={detailBoxStyle}>
        {amountPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Claimed Amount:</strong> {formatBdt(amountPoisha)}
          </Text>
        ) : null}
        {method ? (
          <Text style={detailRowStyle}>
            <strong>Method:</strong> {method}
          </Text>
        ) : null}
        {reason ? (
          <Text style={detailRowStyle}>
            <strong>Reason:</strong> {reason}
          </Text>
        ) : null}
      </div>
      <Button href={billsUrl} style={primaryButtonStyle}>
        Review &amp; Resubmit Payment
      </Button>
      <Text style={mutedParagraphStyle}>
        Please check the transaction reference and submit a new claim or pay online.
      </Text>
    </EmailLayout>
  );
}
