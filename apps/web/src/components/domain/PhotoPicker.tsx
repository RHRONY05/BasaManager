import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ImagePlus, X } from 'lucide-react';
import { uploadFile } from '../../lib/api/payments';
import { safeBlobUrl } from '../../lib/safe-url';

export interface UploadedPhotoItem {
  fileId: string;
  previewUrl: string;
  name: string;
}

export interface PhotoPickerProps {
  photos: UploadedPhotoItem[];
  onChange: (photos: UploadedPhotoItem[]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  maxPhotos?: number;
}

const MAX_BYTES = 5 * 1024 * 1024;

export function PhotoPicker({ photos, onChange, onUploadingChange, maxPhotos = 3 }: PhotoPickerProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  const updateUploading = (delta: number) => {
    setUploadingCount((prev) => {
      const next = Math.max(0, prev + delta);
      onUploadingChange?.(next > 0);
      return next;
    });
  };

  const handleFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (fileList.length === 0) return;

    setError(null);
    const availableSlots = Math.max(0, maxPhotos - photos.length);
    const chosen = fileList.slice(0, availableSlots);

    const validFiles: File[] = [];
    for (const file of chosen) {
      if (file.size > MAX_BYTES) {
        setError(t('maintenance.photoTooLarge'));
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) return;

    let currentPhotos = [...photos];
    updateUploading(validFiles.length);

    for (const file of validFiles) {
      const previewUrl = URL.createObjectURL(file);
      previewUrlsRef.current.add(previewUrl);

      try {
        const res = await uploadFile(file, 'maintenance_photo');
        currentPhotos = [...currentPhotos, { fileId: res.fileId, previewUrl, name: file.name }];
        onChange(currentPhotos);
      } catch (err) {
        URL.revokeObjectURL(previewUrl);
        previewUrlsRef.current.delete(previewUrl);
        setError(err instanceof Error ? err.message : t('maintenance.photoUploadFailed'));
      } finally {
        updateUploading(-1);
      }
    }
  };

  const handleRemove = (fileId: string) => {
    const target = photos.find((p) => p.fileId === fileId);
    if (target) {
      URL.revokeObjectURL(target.previewUrl);
      previewUrlsRef.current.delete(target.previewUrl);
    }
    onChange(photos.filter((p) => p.fileId !== fileId));
  };

  const remaining = maxPhotos - photos.length;

  return (
    <div className="stack-sm">
      <div className="thumbs thumbs--row">
        {photos.map((photo, index) => (
          <div key={photo.fileId} className="thumb">
            <img src={safeBlobUrl(photo.previewUrl)} alt={t('maintenance.photoAlt', { index: index + 1 })} />
            <button
              type="button"
              onClick={() => handleRemove(photo.fileId)}
              aria-label={t('maintenance.removePhotoAria', { index: index + 1 })}
              className="icon-btn"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}

        {remaining > 0 && (
          <button
            type="button"
            data-allow-wrap
            onClick={() => inputRef.current?.click()}
            disabled={uploadingCount > 0}
            aria-label={t('maintenance.addPhotoAria', { remaining })}
            className="dropzone thumb"
          >
            {uploadingCount > 0 ? (
              <>
                <span className="spinner" aria-hidden="true" />
                <span>{t('maintenance.photoUploading')}</span>
              </>
            ) : (
              <>
                <ImagePlus aria-hidden="true" />
                <span>{t('maintenance.addPhoto')}</span>
              </>
            )}
          </button>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        onChange={(e) => void handleFilesSelected(e)}
        className="sr-only"
        data-testid="maintenance-photo-input"
      />

      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
