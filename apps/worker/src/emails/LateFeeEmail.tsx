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

export interface LateFeeEmailProps {
  billUrl: string;
  recipientName?: string;
  unitLabel?: string;
  buildingName?: string;
  periodMonth?: string;
  feePoisha?: number;
  totalPoisha?: number;
}

export function LateFeeEmail({
  billUrl,
  recipientName,
  unitLabel,
  buildingName,
  periodMonth,
  feePoisha,
  totalPoisha,
}: LateFeeEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview={`A late fee${feePoisha !== undefined ? ` of ${formatBdt(feePoisha)}` : ''} was applied to your bill.`}
      heading="Late fee applied to your bill"
      badgeText="Late Fee"
      badgeTone="alert"
    >
      <Text style={paragraphStyle}>
        {recipientName ? `Hello ${recipientName},` : 'Hello,'} a late fee has been added to your overdue bill
        {unitLabel ? ` for ${unitLabel}` : ''}
        {buildingName ? ` (${buildingName})` : ''}.
      </Text>
      <div style={detailBoxStyle}>
        {periodMonth ? (
          <Text style={detailRowStyle}>
            <strong>Billing Period:</strong> {periodMonth}
          </Text>
        ) : null}
        {feePoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Late Fee Added:</strong> {formatBdt(feePoisha)}
          </Text>
        ) : null}
        {totalPoisha !== undefined ? (
          <Text style={detailRowStyle}>
            <strong>Updated Bill Total:</strong> {formatBdt(totalPoisha)}
          </Text>
        ) : null}
      </div>
      <Button href={billUrl} style={primaryButtonStyle}>
        View Updated Bill
      </Button>
      <Text style={mutedParagraphStyle}>Please complete payment at your earliest convenience.</Text>
    </EmailLayout>
  );
}
