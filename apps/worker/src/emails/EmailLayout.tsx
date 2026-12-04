import * as React from 'react';
import { Body, Container, Head, Hr, Html, Preview, Section, Text } from '@react-email/components';

export const BRAND_ACCENT = '#0b5a61';
export const BRAND_BG = '#f5f3ee';
export const BRAND_TEXT = '#17201e';
export const BRAND_MUTED = '#52605d';
export const BRAND_BORDER = '#e2dfd7';
export const BRAND_CARD_BG = '#ffffff';
export const BRAND_ALERT = '#b42318';

export function formatBdt(poisha: number | bigint): string {
  const num = typeof poisha === 'bigint' ? Number(poisha) : poisha;
  const abs = Math.abs(Math.round(num));
  const takaInt = Math.floor(abs / 100);
  const poishaRemainder = abs % 100;
  const sign = num < 0 ? '-' : '';
  const formattedTaka = new Intl.NumberFormat('en-IN').format(takaInt);
  return `${sign}৳${formattedTaka}.${String(poishaRemainder).padStart(2, '0')}`;
}

export interface EmailLayoutProps {
  preview: string;
  heading: string;
  badgeText?: string;
  badgeTone?: 'accent' | 'alert' | 'neutral';
  children: React.ReactNode;
}

export function EmailLayout({
  preview,
  heading,
  badgeText,
  badgeTone = 'accent',
  children,
}: EmailLayoutProps): React.ReactElement {
  const badgeBg = badgeTone === 'alert' ? '#fef3f2' : badgeTone === 'neutral' ? '#f2f4f3' : '#e7f3f4';
  const badgeColor =
    badgeTone === 'alert' ? BRAND_ALERT : badgeTone === 'neutral' ? BRAND_MUTED : BRAND_ACCENT;

  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={bodyStyle}>
        <Container style={containerStyle}>
          <Section style={headerStyle}>
            <Text style={brandTitleStyle}>
              BasaManager <span style={brandBanglaStyle}>(বাসা ম্যানেজার)</span>
            </Text>
          </Section>

          <Section style={cardStyle}>
            {badgeText ? (
              <Text
                style={{
                  ...badgeStyle,
                  backgroundColor: badgeBg,
                  color: badgeColor,
                }}
              >
                {badgeText}
              </Text>
            ) : null}
            <Text style={headingStyle}>{heading}</Text>
            {children}
          </Section>

          <Hr style={hrStyle} />
          <Section style={footerStyle}>
            <Text style={footerTextStyle}>BasaManager — Apartment &amp; Rent Management (Asia/Dhaka)</Text>
            <Text style={footerSubTextStyle}>
              You received this email because of activity on your BasaManager account.
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

export const primaryButtonStyle: React.CSSProperties = {
  backgroundColor: BRAND_ACCENT,
  color: '#ffffff',
  borderRadius: '8px',
  fontSize: '14px',
  fontWeight: 600,
  textDecoration: 'none',
  textAlign: 'center',
  display: 'inline-block',
  padding: '12px 24px',
  marginTop: '8px',
  marginBottom: '16px',
};

export const paragraphStyle: React.CSSProperties = {
  color: BRAND_TEXT,
  fontSize: '15px',
  lineHeight: '24px',
  margin: '0 0 14px 0',
};

export const mutedParagraphStyle: React.CSSProperties = {
  color: BRAND_MUTED,
  fontSize: '13px',
  lineHeight: '20px',
  margin: '8px 0 0 0',
};

export const detailBoxStyle: React.CSSProperties = {
  backgroundColor: BRAND_BG,
  border: `1px solid ${BRAND_BORDER}`,
  borderRadius: '8px',
  padding: '14px 16px',
  margin: '12px 0 18px 0',
};

export const detailRowStyle: React.CSSProperties = {
  color: BRAND_TEXT,
  fontSize: '14px',
  lineHeight: '22px',
  margin: '2px 0',
};

const bodyStyle: React.CSSProperties = {
  backgroundColor: BRAND_BG,
  color: BRAND_TEXT,
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  margin: 0,
  padding: '24px 12px',
};

const containerStyle: React.CSSProperties = {
  maxWidth: '580px',
  margin: '0 auto',
};

const headerStyle: React.CSSProperties = {
  padding: '8px 4px 14px 4px',
};

const brandTitleStyle: React.CSSProperties = {
  color: BRAND_ACCENT,
  fontSize: '20px',
  fontWeight: 700,
  margin: 0,
  letterSpacing: '-0.3px',
};

const brandBanglaStyle: React.CSSProperties = {
  color: BRAND_MUTED,
  fontSize: '14px',
  fontWeight: 500,
};

const cardStyle: React.CSSProperties = {
  backgroundColor: BRAND_CARD_BG,
  border: `1px solid ${BRAND_BORDER}`,
  borderRadius: '12px',
  padding: '28px 24px',
};

const badgeStyle: React.CSSProperties = {
  display: 'inline-block',
  fontSize: '11px',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.6px',
  padding: '4px 10px',
  borderRadius: '999px',
  margin: '0 0 12px 0',
};

const headingStyle: React.CSSProperties = {
  color: BRAND_TEXT,
  fontSize: '20px',
  fontWeight: 700,
  lineHeight: '28px',
  margin: '0 0 14px 0',
};

const hrStyle: React.CSSProperties = {
  borderColor: BRAND_BORDER,
  margin: '20px 0 14px 0',
};

const footerStyle: React.CSSProperties = {
  padding: '0 4px',
};

const footerTextStyle: React.CSSProperties = {
  color: BRAND_MUTED,
  fontSize: '12px',
  lineHeight: '18px',
  margin: '0 0 4px 0',
};

const footerSubTextStyle: React.CSSProperties = {
  color: BRAND_MUTED,
  fontSize: '11px',
  lineHeight: '16px',
  margin: 0,
};
