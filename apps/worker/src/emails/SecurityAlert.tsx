import * as React from 'react';
import { Button, Text } from '@react-email/components';
import { EmailLayout, mutedParagraphStyle, paragraphStyle, primaryButtonStyle } from './EmailLayout.js';

/** What triggered the alert: refresh-token reuse (default) or the login lockout (V16 L1). */
export type SecurityAlertKind = 'session_reuse' | 'account_locked';

export interface SecurityAlertProps {
  accountUrl: string;
  kind?: SecurityAlertKind;
}

export function SecurityAlert({
  accountUrl,
  kind = 'session_reuse',
}: SecurityAlertProps): React.ReactElement {
  if (kind === 'account_locked') {
    return (
      <EmailLayout
        preview="Security alert: your account was locked for 15 minutes after repeated wrong passwords."
        heading="Security Alert: Account Locked"
        badgeText="Security Alert"
        badgeTone="alert"
      >
        <Text style={paragraphStyle}>
          Someone entered a wrong password for your BasaManager account 5 times in a row, so the account is
          locked for 15 minutes. Nobody can sign in during the lock, not even with the right password.
        </Text>
        <Text style={paragraphStyle}>
          If this was you, wait 15 minutes and try again, or reset your password from the sign-in page.
        </Text>
        <Button href={accountUrl} style={primaryButtonStyle}>
          Review Account Security
        </Button>
        <Text style={mutedParagraphStyle}>If this was not you, change your password once the lock ends.</Text>
      </EmailLayout>
    );
  }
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
