import * as React from 'react';
import { Button, Link, Text } from '@react-email/components';
import { EmailLayout, mutedParagraphStyle, paragraphStyle, primaryButtonStyle } from './EmailLayout.js';

export interface PasswordResetProps {
  resetUrl: string;
}

export function PasswordReset({ resetUrl }: PasswordResetProps): React.ReactElement {
  return (
    <EmailLayout
      preview="Reset your BasaManager password."
      heading="Reset your password"
      badgeText="Password Reset"
    >
      <Text style={paragraphStyle}>
        We received a request to reset your BasaManager password. Click the button below to choose a new
        password.
      </Text>
      <Button href={resetUrl} style={primaryButtonStyle}>
        Reset Password
      </Button>
      <Text style={mutedParagraphStyle}>
        Or copy and paste this URL into your browser: <Link href={resetUrl}>{resetUrl}</Link>
      </Text>
      <Text style={mutedParagraphStyle}>
        This link expires in 30 minutes. If you did not request a password reset, you can safely ignore this
        email.
      </Text>
    </EmailLayout>
  );
}
