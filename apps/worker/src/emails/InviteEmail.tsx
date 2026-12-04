import * as React from 'react';
import { Button, Link, Text } from '@react-email/components';
import {
  EmailLayout,
  detailBoxStyle,
  detailRowStyle,
  mutedParagraphStyle,
  paragraphStyle,
  primaryButtonStyle,
} from './EmailLayout.js';

export interface InviteEmailProps {
  inviteUrl: string;
  role?: string;
  orgName?: string;
  tenantName?: string;
}

export function InviteEmail({ inviteUrl, role, orgName, tenantName }: InviteEmailProps): React.ReactElement {
  const roleLabel = role === 'caretaker' ? 'Caretaker' : role === 'tenant' ? 'Tenant' : 'Member';

  return (
    <EmailLayout
      preview={`You have been invited to join ${orgName ?? 'BasaManager'} as a ${roleLabel}.`}
      heading="You've been invited to BasaManager"
      badgeText={`${roleLabel} Invitation`}
    >
      <Text style={paragraphStyle}>
        {tenantName ? `Hello ${tenantName}, ` : 'Hello, '}
        you have been invited to join {orgName ? <strong>{orgName}</strong> : 'an organization'} on
        BasaManager as a <strong>{roleLabel}</strong>.
      </Text>
      <div style={detailBoxStyle}>
        {orgName ? (
          <Text style={detailRowStyle}>
            <strong>Organization:</strong> {orgName}
          </Text>
        ) : null}
        <Text style={detailRowStyle}>
          <strong>Role:</strong> {roleLabel}
        </Text>
      </div>
      <Button href={inviteUrl} style={primaryButtonStyle}>
        Accept Invitation
      </Button>
      <Text style={mutedParagraphStyle}>
        Or open this link: <Link href={inviteUrl}>{inviteUrl}</Link>
      </Text>
      <Text style={mutedParagraphStyle}>This invitation expires in 7 days.</Text>
    </EmailLayout>
  );
}
