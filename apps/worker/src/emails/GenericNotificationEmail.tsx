import * as React from 'react';
import { Button, Text } from '@react-email/components';
import { EmailLayout, mutedParagraphStyle, paragraphStyle, primaryButtonStyle } from './EmailLayout.js';

export interface GenericNotificationEmailProps {
  preview: string;
  heading: string;
  badgeText?: string;
  badgeTone?: 'accent' | 'alert' | 'neutral';
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}

export function GenericNotificationEmail({
  preview,
  heading,
  badgeText,
  badgeTone = 'accent',
  body,
  ctaLabel,
  ctaUrl,
  footerNote,
}: GenericNotificationEmailProps): React.ReactElement {
  return (
    <EmailLayout preview={preview} heading={heading} badgeText={badgeText} badgeTone={badgeTone}>
      <Text style={paragraphStyle}>{body}</Text>
      {ctaUrl && ctaLabel ? (
        <Button href={ctaUrl} style={primaryButtonStyle}>
          {ctaLabel}
        </Button>
      ) : null}
      {footerNote ? <Text style={mutedParagraphStyle}>{footerNote}</Text> : null}
    </EmailLayout>
  );
}
