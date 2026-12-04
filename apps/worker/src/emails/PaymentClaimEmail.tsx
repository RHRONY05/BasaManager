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

export interface PaymentClaimEmailProps {
  paymentsUrl: string;
  recipientName?: string;
  tenantName?: string;
  unitLabel?: string;
  buildingName?: string;
  amountPoisha?: number;
  method?: string;
  reference?: string;
  paidOn?: string;
}

export function PaymentClaimEmail({
  paymentsUrl,
  recipientName,
  tenantName,
  unitLabel,
  buildingName,
  amountPoisha,
  method,
  reference,
  paidOn,
}: PaymentClaimEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview={`New payment claim${amountPoisha !== undefined ? ` of ${formatBdt(amountPoisha)}` : ''} awaiting review.`}
      heading="New payment claim submitted"
      badgeText="Pending Review"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName}, ` : 'Hello, '}
        {tenantName ?? 'a tenant'}
        {unitLabel ? ` (${unitLabel}${buildingName ? `, ${buildingName}` : ''})` : ''} submitted a payment
        claim for review.
      </Text>
      <div style={detailBoxStyle}>
        {amountPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Amount:</strong> {formatBdt(amountPoisha)}
          </Text>
        ) : null}
        {method ? (
          <Text style={detailRowStyle}>
            <strong>Method:</strong> {method}
          </Text>
        ) : null}
        {reference ? (
          <Text style={detailRowStyle}>
            <strong>Reference / TrxID:</strong> {reference}
          </Text>
        ) : null}
        {paidOn ? (
          <Text style={detailRowStyle}>
            <strong>Paid On:</strong> {paidOn}
          </Text>
        ) : null}
      </div>
      <Button href={paymentsUrl} style={primaryButtonStyle}>
        Review Payment Claim
      </Button>
      <Text style={mutedParagraphStyle}>
        Confirm or reject this claim in BasaManager after verifying the payment details.
      </Text>
    </EmailLayout>
  );
}
