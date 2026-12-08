import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  FileText,
  IdCard,
  Lock,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DocumentDto, DocumentKind } from '@bm/shared';
import {
  getDocumentSignedUrl,
  uploadDocumentFile,
  useAttachDocument,
  useDeleteDocument,
  useLeaseDocuments,
} from '../../lib/api/documents';
import { formatDate } from '../../lib/format';
import { Skeleton } from '../ui/Skeleton';
import { ErrorState } from '../ui/ErrorState';
import { EmptyState } from '../ui/EmptyState';
import { useToast } from '../ui/Toast';

export interface DocumentListProps {
  leaseId: string;
  tenantName?: string;
  canUpload?: boolean;
  canDelete?: boolean;
  isTenantView?: boolean;
}

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/jpg', 'image/png']);

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMimeLabel(mime: string): string {
  if (mime === 'application/pdf') return 'PDF';
  if (mime === 'image/jpeg') return 'JPG';
  if (mime === 'image/png') return 'PNG';
  return mime.toUpperCase();
}

export function DocumentList({
  leaseId,
  tenantName,
  canUpload = false,
  canDelete = false,
  isTenantView = false,
}: DocumentListProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const headingId = useId();
  const uploadTitleId = useId();
  const deleteTitleId = useId();
  const previewTitleId = useId();
  const kindSelectId = useId();
  const fileInputId = useId();

  const { data: documents = [], isPending, isError, error, refetch } = useLeaseDocuments(leaseId);
  const attachMutation = useAttachDocument(leaseId);
  const deleteMutation = useDeleteDocument(leaseId);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [kind, setKind] = useState<DocumentKind>('nid_front');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const [openingId, setOpeningId] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    name: string;
    url: string;
    isPdf: boolean;
  } | null>(null);

  const [deletingDoc, setDeletingDoc] = useState<DocumentDto | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!uploadOpen && !previewDoc && !deletingDoc) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (previewDoc) setPreviewDoc(null);
      else if (deletingDoc && !deleteMutation.isPending) setDeletingDoc(null);
      else if (uploadOpen && !isUploading && !attachMutation.isPending) setUploadOpen(false);
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [uploadOpen, previewDoc, deletingDoc, isUploading, attachMutation.isPending, deleteMutation.isPending]);

  const getKindLabel = (docKind: DocumentKind) => t(`documents.kinds.${docKind}`);

  const openUploadDialog = () => {
    setKind('nid_front');
    setSelectedFile(null);
    setUploadError(null);
    setUploadOpen(true);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setUploadError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setUploadError(t('documents.validation.fileTooLarge'));
      setSelectedFile(null);
      return;
    }
    if (file.type && !ALLOWED_MIMES.has(file.type.toLowerCase())) {
      setUploadError(t('documents.validation.unsupportedType'));
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);

    if (!selectedFile) {
      setUploadError(t('documents.validation.fileRequired'));
      return;
    }

    setIsUploading(true);
    try {
      const uploaded = await uploadDocumentFile(selectedFile);
      await attachMutation.mutateAsync({
        kind,
        fileId: uploaded.fileId,
      });
      showToast(t('documents.uploadedToast'), 'success');
      setUploadOpen(false);
      setSelectedFile(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('status.error');
      setUploadError(msg);
    } finally {
      setIsUploading(false);
    }
  };

  const handleViewDocument = async (doc: DocumentDto) => {
    setOpeningId(doc.id);
    try {
      const res = await getDocumentSignedUrl(doc.fileId);
      const isPdf = doc.mime === 'application/pdf';
      if (isPdf) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      }
      setPreviewDoc({
        name: getKindLabel(doc.kind),
        url: res.url,
        isPdf,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('documents.openFailed');
      showToast(msg, 'error');
    } finally {
      setOpeningId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingDoc) return;
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(deletingDoc.id);
      showToast(t('documents.deletedToast'), 'success');
      setDeletingDoc(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('status.error');
      setDeleteError(msg);
    }
  };

  const privacyText = isTenantView
    ? t('documents.privacyTenant')
    : tenantName
      ? t('documents.privacyStaff', { name: tenantName })
      : t('documents.privacyStaffGeneric');

  const uploadBusy = isUploading || attachMutation.isPending;

  return (
    <section className="card min-w-0" aria-labelledby={headingId}>
      <div className="card__head">
        <h2 className="card__title" id={headingId}>
          {t('documents.title')}
        </h2>
        {canUpload && (
          <button
            type="button"
            onClick={openUploadDialog}
            className="btn btn--secondary min-h-tap whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('documents.upload')}</span>
          </button>
        )}
      </div>

      <p className="text-sm text-fg-secondary flex items-start gap-2 min-w-0">
        <Lock className="h-4 w-4 shrink-0 mt-0.5 text-fg-muted" aria-hidden="true" />
        <span className="break-words min-w-0">{privacyText}</span>
      </p>

      {isPending ? (
        <div data-skeleton aria-busy="true" className="space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : isError ? (
        <ErrorState message={error?.message ?? t('status.error')} onRetry={() => void refetch()} />
      ) : documents.length === 0 ? (
        <EmptyState title={t('documents.emptyTitle')} description={t('documents.emptyDesc')} />
      ) : (
        <div>
          {documents.map((doc) => {
            const kindLabel = getKindLabel(doc.kind);
            const isPdf = doc.mime === 'application/pdf';
            const isOpening = openingId === doc.id;
            const DocIcon = doc.kind === 'nid_front' || doc.kind === 'nid_back' ? IdCard : FileText;

            return (
              <div key={doc.id} className="doc" data-testid={`document-row-${doc.id}`}>
                <span className="doc__icon">
                  <DocIcon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="flex-1 min-w-0 space-y-0.5">
                  <p className="font-semibold text-sm text-fg break-words">{kindLabel}</p>
                  <p className="text-xs text-fg-muted break-words tabular-nums">
                    {formatMimeLabel(doc.mime)} · {formatFileSize(doc.sizeBytes)} ·{' '}
                    {t('documents.addedOn', { date: formatDate(doc.createdAt) })} ·{' '}
                    {t('documents.uploadedBy', { name: doc.uploadedBy.fullName })}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleViewDocument(doc)}
                    disabled={isOpening}
                    aria-busy={isOpening}
                    aria-label={
                      isPdf
                        ? t('documents.downloadAction', { name: kindLabel })
                        : t('documents.viewAction', { name: kindLabel })
                    }
                    className="icon-btn"
                    data-testid={`document-view-${doc.id}`}
                  >
                    {isOpening ? (
                      <span className="spinner" aria-hidden="true" />
                    ) : isPdf ? (
                      <Download className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-5 w-5" aria-hidden="true" />
                    )}
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeletingDoc(doc);
                      }}
                      aria-label={t('documents.deleteAction', { name: kindLabel })}
                      className="icon-btn text-danger-text"
                      data-testid={`document-delete-${doc.id}`}
                    >
                      <Trash2 className="h-5 w-5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Upload Document Dialog */}
      {uploadOpen && (
        <div className="dialog-layer">
          <div
            className="scrim"
            onClick={() => {
              if (!uploadBusy) setUploadOpen(false);
            }}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" aria-labelledby={uploadTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h3 id={uploadTitleId} className="dialog__title">
                {t('documents.uploadTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                disabled={uploadBusy}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {uploadError && (
              <div role="alert" className="banner banner--danger">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="banner__body">
                  <span>{uploadError}</span>
                </div>
              </div>
            )}

            <form onSubmit={handleUploadSubmit} className="space-y-4">
              <div className="field">
                <label className="label" htmlFor={kindSelectId}>
                  {t('documents.kindLabel')}
                </label>
                <div className="select-wrap">
                  <select
                    id={kindSelectId}
                    value={kind}
                    onChange={(e) => setKind(e.target.value as DocumentKind)}
                    disabled={uploadBusy}
                    className="select"
                  >
                    <option value="nid_front">{t('documents.kinds.nid_front')}</option>
                    <option value="nid_back">{t('documents.kinds.nid_back')}</option>
                    <option value="agreement">{t('documents.kinds.agreement')}</option>
                    <option value="other">{t('documents.kinds.other')}</option>
                  </select>
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor={fileInputId}>
                  {t('documents.fileLabel')}
                </label>
                <input
                  id={fileInputId}
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                  onChange={handleFileChange}
                  disabled={uploadBusy}
                  className="input"
                />
                <span className="hint">{t('documents.fileHint')}</span>
                {selectedFile && (
                  <span className="text-xs font-medium text-fg-secondary break-words">
                    {t('documents.selectedFile', { name: selectedFile.name })}
                  </span>
                )}
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-3 border-t border-border-muted">
                <button
                  type="button"
                  onClick={() => setUploadOpen(false)}
                  disabled={uploadBusy}
                  className="btn btn--secondary w-full sm:w-auto"
                >
                  {t('actions.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={uploadBusy || !selectedFile}
                  aria-busy={uploadBusy}
                  className="btn btn--primary w-full sm:w-auto"
                >
                  {uploadBusy ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{uploadBusy ? t('documents.uploading') : t('documents.uploadBtn')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Document Preview Dialog */}
      {previewDoc && (
        <div className="dialog-layer">
          <div className="scrim" onClick={() => setPreviewDoc(null)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-labelledby={previewTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h3 id={previewTitleId} className="dialog__title">
                {t('documents.previewTitle', { name: previewDoc.name })}
              </h3>
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {previewDoc.isPdf ? (
              <p className="text-sm text-fg-secondary">{t('documents.privacyTenant')}</p>
            ) : (
              <div className="rounded-md border border-border overflow-hidden bg-muted flex items-center justify-center">
                <img src={previewDoc.url} alt={previewDoc.name} className="max-h-96 w-auto object-contain" />
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 border-t border-border-muted">
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="btn btn--secondary w-full sm:w-auto"
              >
                {t('account.dismiss')}
              </button>
              <a
                href={previewDoc.url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn--primary w-full sm:w-auto"
                data-button
              >
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('documents.openInNewTab')}</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deletingDoc && (
        <div className="dialog-layer">
          <div
            className="scrim"
            onClick={() => {
              if (!deleteMutation.isPending) setDeletingDoc(null);
            }}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" aria-labelledby={deleteTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h3 id={deleteTitleId} className="dialog__title text-danger-text">
                {t('documents.deleteConfirmTitle', { name: getKindLabel(deletingDoc.kind) })}
              </h3>
              <button
                type="button"
                onClick={() => setDeletingDoc(null)}
                disabled={deleteMutation.isPending}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-fg-secondary">{t('documents.deleteConfirmDesc')}</p>

            {deleteError && (
              <div role="alert" className="banner banner--danger">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="banner__body">
                  <span>{deleteError}</span>
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-3 border-t border-border-muted">
              <button
                type="button"
                onClick={() => setDeletingDoc(null)}
                disabled={deleteMutation.isPending}
                className="btn btn--secondary w-full sm:w-auto"
              >
                {t('actions.cancel')}
              </button>
              <button
                data-writes
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleteMutation.isPending}
                aria-busy={deleteMutation.isPending}
                className="btn btn--danger w-full sm:w-auto"
              >
                {deleteMutation.isPending && <span className="spinner" aria-hidden="true" />}
                <span>
                  {deleteMutation.isPending ? t('documents.deleting') : t('documents.deleteConfirmBtn')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
