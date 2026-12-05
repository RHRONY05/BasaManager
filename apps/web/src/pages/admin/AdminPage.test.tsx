import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminPage from './AdminPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';

const org1 = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Chowdhury Properties',
  slug: 'chowdhury-properties',
  status: 'active' as const,
  isDemo: false,
  createdAt: '2026-01-15T10:00:00.000Z',
  buildingCount: 2,
  unitCount: 14,
  activeLeaseCount: 12,
  memberCount: 15,
};

const org2 = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Paused Tower Ltd',
  slug: 'paused-tower',
  status: 'suspended' as const,
  isDemo: false,
  createdAt: '2026-02-20T10:00:00.000Z',
  buildingCount: 1,
  unitCount: 6,
  activeLeaseCount: 0,
  memberCount: 2,
};

describe('AdminPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter>
            <AdminPage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('lists organisations, filters by status, and suspends with required reason validation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [org1, org2],
          page: { nextCursor: null },
        }),
      }),
    );

    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (String(url).includes('/suspend') && opts?.method === 'POST') {
        return { id: org1.id, status: 'suspended' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId(`org-row-${org1.id}`)).toBeInTheDocument();
      expect(screen.getByTestId(`org-row-${org2.id}`)).toBeInTheDocument();
    });

    // No monetary BDT amounts shown
    expect(document.body.textContent ?? '').not.toMatch(/৳/);

    // Filter to Suspended only
    fireEvent.click(screen.getByTestId('filter-suspended'));
    expect(screen.queryByTestId(`org-row-${org1.id}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`org-row-${org2.id}`)).toBeInTheDocument();

    // Back to All
    fireEvent.click(screen.getByTestId('filter-all'));
    expect(screen.getByTestId(`org-row-${org1.id}`)).toBeInTheDocument();

    // Open Suspend dialog on org1
    fireEvent.click(screen.getByTestId(`suspend-btn-${org1.id}`));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Short reason triggers validation
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: 'no' } });
    fireEvent.click(screen.getByTestId('confirm-org-action'));
    expect(await screen.findByText(/at least 3 characters/i)).toBeInTheDocument();

    // Valid reason calls suspend endpoint
    fireEvent.change(screen.getByLabelText(/^reason/i), {
      target: { value: 'Terms of service investigation' },
    });
    fireEvent.click(screen.getByTestId('confirm-org-action'));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/admin/orgs/${org1.id}/suspend`,
        expect.objectContaining({
          method: 'POST',
          body: { reason: 'Terms of service investigation' },
        }),
      );
    });
  });

  it('reactivates a suspended organisation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [org2],
          page: { nextCursor: null },
        }),
      }),
    );

    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (String(url).includes('/reactivate') && opts?.method === 'POST') {
        return { id: org2.id, status: 'active' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId(`reactivate-btn-${org2.id}`)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId(`reactivate-btn-${org2.id}`));
    fireEvent.click(screen.getByTestId('confirm-org-action'));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/admin/orgs/${org2.id}/reactivate`,
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });
});
