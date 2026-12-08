import { useTranslation } from 'react-i18next';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { ApiRequestError } from '../../lib/api/client';
import { useResendVerification } from '../../lib/api/verification';

/**
 * Shown inside the add-building, create-lease and invite dialogs when the API answers 403
 * `EMAIL_NOT_VERIFIED` (06-UI "Unverified email"): explains why, and offers to resend the verification link.
 */
export function EmailNotVerifiedNotice() {
  const { t } = useTranslation();
  const resend = useResendVerification();

  const resendError =
    resend.error instanceof ApiRequestError && resend.error.code === 'RATE_LIMITED'
      ? t('auth.rateLimited')
      : t('status.error');

  return (
    <div role="alert" className="field-error flex-col">
      <div className="flex gap-1.5 items-start">
        <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span>{t('auth.emailNotVerified')}</span>
      </div>
      {resend.isSuccess ? (
        <p className="flex gap-1.5 items-start text-success-text" role="status">
          <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{t('auth.verificationResent')}</span>
        </p>
      ) : (
        <div className="flex flex-col gap-1 items-start">
          <button
            data-writes
            type="button"
            className="btn btn--secondary"
            onClick={() => resend.mutate()}
            disabled={resend.isPending}
            aria-busy={resend.isPending}
          >
            {resend.isPending ? t('auth.sendingVerification') : t('auth.resendVerification')}
          </button>
          {resend.isError && <span>{resendError}</span>}
        </div>
      )}
    </div>
  );
}
