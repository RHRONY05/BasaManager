import { useMutation } from '@tanstack/react-query';
import { apiFetch, ApiRequestError } from './client';

/** `POST /api/auth/resend-verification`: mails a new verification link to the signed-in user. */
export function useResendVerification() {
  return useMutation({
    mutationFn: () => apiFetch<{ sent: boolean }>('/api/auth/resend-verification', { method: 'POST' }),
  });
}

/** True for the API's 403 `EMAIL_NOT_VERIFIED` (V16: unverified landlords cannot create data or invite). */
export function isEmailNotVerified(err: unknown): boolean {
  return err instanceof ApiRequestError && err.code === 'EMAIL_NOT_VERIFIED';
}
