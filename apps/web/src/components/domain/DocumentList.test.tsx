import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DocumentList } from './DocumentList';
import { ToastProvider } from '../ui/Toast';
import * as ClientModule from '../../lib/api/client';

const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const FILE_ID = '33333333-3333-4333-8333-333333333333';

const sampleDoc = {
  id: DOC_ID,
  leaseId: LEASE_ID,
  kind: 'nid_front' as const,
  fileId: FILE_ID,
  mime: 'image/png',
  sizeBytes: 2048,
  uploadedBy: {
    id: '44444444-4444-4444-8444-444444444444',
    fullName: 'Farhana Chowdhury',
  },
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('DocumentList', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  });

  const renderList = (props: { canUpload?: boolean; canDelete?: boolean; isTenantView?: boolean } = {}) =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <DocumentList
            leaseId={LEASE_ID}
            tenantName="Nusrat Jahan"
            canUpload={props.canUpload ?? true}
            canDelete={props.canDelete ?? true}
            isTenantView={props.isTenantView ?? false}
          />
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows skeleton, empty state, and error state with retry', async () => {
    const apiSpy = vi
      .spyOn(ClientModule, 'apiFetch')
      .mockRejectedValueOnce(new Error('Failed to load documents'))
      .mockResolvedValueOnce([]);

    const { container } = renderList();
    expect(container.querySelector('[data-skeleton]')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to load documents/i);
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.getByText(/no documents yet/i)).toBeInTheDocument();
    });
    expect(apiSpy).toHaveBeenCalledTimes(2);
  });

  it('views via signed URL, uploads a new document, and deletes for landlord', async () => {
    let deleted = false;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === `/api/leases/${LEASE_ID}/documents` && (!opts?.method || opts.method === 'GET')) {
        return deleted ? [] : [sampleDoc];
      }
      if (url === `/api/files/${FILE_ID}/url`) {
        return { url: '/api/files/local/signed-url', expiresAt: '2026-12-01T10:05:00.000Z' };
      }
      if (url === '/api/files' && opts?.method === 'POST') {
        return {
          fileId: '55555555-5555-4555-8555-555555555555',
          publicId: 'basamanager/test/org/o/document/5555',
          kind: 'document',
          sizeBytes: 1024,
          mime: 'image/png',
        };
      }
      if (url === `/api/leases/${LEASE_ID}/documents` && opts?.method === 'POST') {
        return {
          ...sampleDoc,
          id: '66666666-6666-4666-8666-666666666666',
          kind: 'nid_back',
        };
      }
      if (url === `/api/documents/${DOC_ID}` && opts?.method === 'DELETE') {
        deleted = true;
        return { deleted: true };
      }
      return {};
    });

    renderList({ canUpload: true, canDelete: true });

    await waitFor(() => {
      expect(screen.getByTestId(`document-row-${DOC_ID}`)).toBeInTheDocument();
    });

    // View via signed URL
    fireEvent.click(screen.getByTestId(`document-view-${DOC_ID}`));
    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(`/api/files/${FILE_ID}/url`, expect.anything());
      expect(screen.getByRole('img', { name: 'NID — front' })).toHaveAttribute(
        'src',
        '/api/files/local/signed-url',
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Upload document
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'nid-back.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Document type'), { target: { value: 'nid_back' } });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload document' }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith('/api/files', expect.objectContaining({ method: 'POST' }));
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/leases/${LEASE_ID}/documents`,
        expect.objectContaining({
          method: 'POST',
          body: { kind: 'nid_back', fileId: '55555555-5555-4555-8555-555555555555' },
        }),
      );
    });

    // Delete with confirmation dialog
    fireEvent.click(screen.getByTestId(`document-delete-${DOC_ID}`));
    expect(screen.getByRole('heading', { name: /Delete NID — front\?/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete document' }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/documents/${DOC_ID}`,
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });

  it('hides delete button for tenant view (canDelete=false)', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue([sampleDoc]);

    renderList({ canUpload: true, canDelete: false, isTenantView: true });

    await waitFor(() => {
      expect(screen.getByTestId(`document-row-${DOC_ID}`)).toBeInTheDocument();
    });
    expect(screen.queryByTestId(`document-delete-${DOC_ID}`)).not.toBeInTheDocument();
  });
});
