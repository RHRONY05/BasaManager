import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EmailNotVerifiedNotice } from './EmailNotVerifiedNotice';
import { AddBuildingDialog } from '../../pages/landlord/AddBuildingDialog';
import * as ClientModule from '../../lib/api/client';
import { isEmailNotVerified } from '../../lib/api/verification';

const notVerified = () =>
  new ClientModule.ApiRequestError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address first.', 'req-1');

describe('EmailNotVerifiedNotice (V16 review #4)', () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });
  const wrap = (ui: React.ReactNode) =>
    render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);

  it('explains the block and resends the verification email (loading, then sent)', async () => {
    let resolve: (v: unknown) => void = () => {};
    const spy = vi
      .spyOn(ClientModule, 'apiFetch')
      .mockImplementation(() => new Promise((r) => (resolve = r)) as never);
    wrap(<EmailNotVerifiedNotice />);

    expect(screen.getByText(/verify your email first/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /resend verification email/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /sending/i })).toBeDisabled());
    expect(spy).toHaveBeenCalledWith('/api/auth/resend-verification', { method: 'POST' });

    resolve({ sent: true });
    await waitFor(() => expect(screen.getByText(/verification email sent/i)).toBeInTheDocument());
  });

  it('shows the rate-limit message and keeps the button for a retry', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockRejectedValue(
      new ClientModule.ApiRequestError(429, 'RATE_LIMITED', 'Too many', 'req-2'),
    );
    wrap(<EmailNotVerifiedNotice />);
    fireEvent.click(screen.getByRole('button', { name: /resend verification email/i }));
    await waitFor(() => expect(screen.getByText(/too many requests/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /resend verification email/i })).toBeEnabled();
  });

  it('isEmailNotVerified recognises only the EMAIL_NOT_VERIFIED code', () => {
    expect(isEmailNotVerified(notVerified())).toBe(true);
    expect(isEmailNotVerified(new ClientModule.ApiRequestError(403, 'FORBIDDEN', 'x', 'r'))).toBe(false);
    expect(isEmailNotVerified(new Error('x'))).toBe(false);
  });

  it('AddBuildingDialog shows the notice (not the raw message) on 403 EMAIL_NOT_VERIFIED', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockRejectedValue(notVerified());
    wrap(<AddBuildingDialog isOpen onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/building name/i), { target: { value: 'Palm Court' } });
    fireEvent.change(screen.getByLabelText(/^address/i), { target: { value: 'Road 5' } });
    fireEvent.submit(screen.getByLabelText(/building name/i).closest('form')!);
    await waitFor(() => expect(screen.getByText(/verify your email first/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /resend verification email/i })).toBeInTheDocument();
    expect(screen.queryByText('Verify your email address first.')).not.toBeInTheDocument();
  });
});
