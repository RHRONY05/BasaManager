import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RequestNewPage from './RequestNewPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';

const leaseId = '55555555-5555-4555-8555-555555555555';
const fileId = '99999999-9999-4999-8999-999999999999';
const createdRequestId = '11111111-1111-4111-8111-111111111111';

const activeLease = {
  id: leaseId,
  orgId: '88888888-8888-4888-8888-888888888888',
  unitId: '44444444-4444-4444-8444-444444444444',
  unit: {
    id: '44444444-4444-4444-8444-444444444444',
    label: '4A',
    floor: 4,
    type: 'family_flat',
    buildingId: '22222222-2222-4222-8222-222222222222',
    buildingName: 'Shanti Neer',
  },
  status: 'active',
  startDate: '2026-01-01',
  endDate: null,
  noticeDate: null,
  monthlyRentPoisha: 1800000,
  depositPoisha: 3600000,
  depositHeldPoisha: 3600000,
  householdSize: 3,
  moveInReading: null,
  charges: [],
  tenants: [],
  creditPoisha: 0,
  duesPoisha: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('RequestNewPage', () => {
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

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/t/requests/new']}>
            <Routes>
              <Route path="/t/requests/new" element={<RequestNewPage />} />
              <Route path={`/t/requests/${createdRequestId}`} element={<div>Created Detail Page</div>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('validates title and description, uploads a photo, and submits request', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/leases/active') return activeLease;
      if (url === '/api/files' && opts?.method === 'POST') {
        return {
          fileId,
          publicId: 'local/photo',
          kind: 'maintenance_photo',
          sizeBytes: 100,
          mime: 'image/png',
        };
      }
      if (url === '/api/maintenance' && opts?.method === 'POST') {
        return {
          id: createdRequestId,
          buildingId: activeLease.unit.buildingId,
          buildingName: 'Shanti Neer',
          unitId: activeLease.unitId,
          unitLabel: '4A',
          leaseId,
          createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
          category: 'electrical',
          priority: 'urgent',
          title: 'Main switch sparking',
          description: 'Breaker panel sparks when AC turns on.',
          status: 'open',
          assignee: null,
          resolvedAt: null,
          closedAt: null,
          reopenCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          photoFileIds: [fileId],
          canReopenUntil: null,
        };
      }
      if (typeof url === 'string' && url.startsWith(`/api/files/${fileId}`)) {
        return { url: 'https://files.test/thumb.png', expiresAt: '2030-01-01T00:00:00.000Z' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByLabelText(/short title/i)).toBeInTheDocument();
    });

    // Submit empty to trigger Zod validation errors
    fireEvent.click(screen.getAllByRole('button', { name: /send request/i })[0]!);

    await waitFor(() => {
      expect(screen.getByText(/title must be at least 3 characters/i)).toBeInTheDocument();
      expect(screen.getByText(/description is required/i)).toBeInTheDocument();
    });

    // Pick category + priority
    fireEvent.click(screen.getByRole('radio', { name: /electrical/i }));
    fireEvent.click(screen.getByRole('button', { name: /urgent/i }));

    fireEvent.change(screen.getByLabelText(/short title/i), {
      target: { value: 'Main switch sparking' },
    });
    fireEvent.change(screen.getByLabelText(/what's happening/i), {
      target: { value: 'Breaker panel sparks when AC turns on.' },
    });

    // Upload 1 photo
    const fileInput = screen.getByTestId('maintenance-photo-input');
    const file = new File(['png-bytes'], 'spark.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByAltText(/maintenance photo 1/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: /send request/i })[0]!);

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/maintenance',
        expect.objectContaining({
          method: 'POST',
          body: {
            leaseId,
            category: 'electrical',
            priority: 'urgent',
            title: 'Main switch sparking',
            description: 'Breaker panel sparks when AC turns on.',
            photoFileIds: [fileId],
          },
        }),
      );
      expect(screen.getByText('Created Detail Page')).toBeInTheDocument();
    });
  });
});
