import { useTranslation } from 'react-i18next';
import { LogOut, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../app/auth/AuthContext';
import { OrgSwitcher } from '../../components/ui/OrgSwitcher';

export default function SuspendedPage() {
  const { t } = useTranslation();
  const { activeOrg, memberships, signOut } = useAuth();
  const hasMultipleOrgs = memberships.length > 1;

  return (
    <div className="min-h-dvh bg-bg text-fg flex items-center justify-center p-4 sm:p-6">
      <main className="card p-6 sm:p-8 max-w-md w-full space-y-6 text-center min-w-0">
        <div className="mx-auto w-12 h-12 rounded-full bg-danger-soft text-danger-primary flex items-center justify-center">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>

        <div className="space-y-2 min-w-0">
          <h1 className="text-2xl font-bold text-fg break-words">{t('suspended.title')}</h1>
          <p className="text-sm text-fg-secondary break-words">
            {activeOrg?.orgName
              ? t('suspended.descriptionWithOrg', { orgName: activeOrg.orgName })
              : t('suspended.description')}
          </p>
        </div>

        <div className="flex flex-col gap-3 items-stretch">
          {hasMultipleOrgs && (
            <div className="flex flex-col gap-1.5 text-left">
              <span className="text-xs font-semibold text-fg-muted">{t('suspended.switchOrgLabel')}</span>
              <OrgSwitcher className="w-full" />
            </div>
          )}

          <button
            type="button"
            onClick={() => void signOut()}
            className="btn btn--primary btn--block min-h-tap"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>{t('account.signOut')}</span>
          </button>
        </div>
      </main>
    </div>
  );
}
