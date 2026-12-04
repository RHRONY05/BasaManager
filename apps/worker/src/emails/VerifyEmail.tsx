import * as React from 'react';
import { Button, Link, Text } from '@react-email/components';
import { EmailLayout, mutedParagraphStyle, paragraphStyle, primaryButtonStyle } from './EmailLayout.js';

export interface VerifyEmailProps {
  verifyUrl: string;
}

export function VerifyEmail({ verifyUrl }: VerifyEmailProps): React.ReactElement {
  return (
    <EmailLayout
      preview="Verify your email address to activate your BasaManager account."
      heading="Verify your email address"
      badgeText="Account Verification"
    >
      <Text style={paragraphStyle}>
        Welcome to BasaManager! Please confirm your email address by clicking the button below.
      </Text>
      <Button href={verifyUrl} style={primaryButtonStyle}>
        Verify Email
      </Button>
      <Text style={mutedParagraphStyle}>
        Or copy and paste this URL into your browser: <Link href={verifyUrl}>{verifyUrl}</Link>
      </Text>
      <Text style={mutedParagraphStyle}>This verification link expires in 24 hours.</Text>
    </EmailLayout>
  );
}
