import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { isSignedUrlReady, useStatementFileUrl } from '../../lib/api/reports';

/** "Download settlement PDF": polls the file URL while the worker is still rendering (202). */
export function SettlementPdfLink({ fileId }: { fileId: string | null }) {
  const { t } = useTranslation();
  const query = useStatementFileUrl(fileId);

  if (!fileId) return null;
  if (query.isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-danger flex-wrap">
        <span>{t('moveOut.pdfError')}</span>
        <button type="button" onClick={() => void query.refetch()} className="btn btn--secondary">
          {t('actions.retry')}
        </button>
      </div>
    );
  }
  if (isSignedUrlReady(query.data)) {
    return (
      <a
        href={query.data.url}
        download
        data-testid="settlement-pdf-download"
        className="btn btn--secondary"
        data-allow-wrap
      >
        <Download className="h-4 w-4 mr-1.5 shrink-0" aria-hidden="true" />
        <span>{t('moveOut.downloadPdf')}</span>
      </a>
    );
  }
  return (
    <p className="text-sm text-fg-muted flex items-center gap-2" data-testid="settlement-pdf-rendering">
      <span className="spinner" aria-hidden="true" />
      {t('moveOut.pdfRendering')}
    </p>
  );
}
