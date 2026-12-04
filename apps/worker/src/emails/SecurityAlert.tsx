import * as React from 'react';
import { Button, Text } from '@react-email/components';
import { EmailLayout, mutedParagraphStyle, paragraphStyle, primaryButtonStyle } from './EmailLayout.js';

export interface SecurityAlertProps {
  accountUrl: string;
}

export function SecurityAlert({ accountUrl }: SecurityAlertProps): React.ReactElement {
  return (
    <EmailLayout
      preview="Security alert: All active sessions on your account were revoked."
      heading="Security Alert: Session Revoked"
      badgeText="Security Alert"
      badgeTone="alert"
    >
      <Text style={paragraphStyle}>
        We detected an attempt to reuse an already-rotated session token on your BasaManager account.
      </Text>
      <Text style={paragraphStyle}>
        As a precaution, all active sessions in that login family have been revoked and signed out.
      </Text>
      <Button href={accountUrl} style={primaryButtonStyle}>
        Review Account Security
      </Button>
      <Text style={mutedParagraphStyle}>
        If this was not you, sign in immediately and change your password.
      </Text>
    </EmailLayout>
  );
}
