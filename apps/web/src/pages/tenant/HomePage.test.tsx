import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import HomePage from './HomePage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';

const activeLease = {
  id: '55555555-5555-4555-8555-555555555555',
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
  monthlyRentPoisha: 1500000,
  depositPoisha: 3000000,
  depositHeldPoisha: 3000000,
  householdSize: 3,
  moveInReading: null,
  charges: [],
  tenants: [],
  creditPoisha: 0,
  duesPoisha: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('HomePage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter>
            <HomePage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows due amount, overdue badge, and Pay now / I paid another way buttons', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/dashboard/tenant') {
        return {
          dues: {
            totalPoisha: 1647500,
            billCount: 1,
            nextDueDate: '2026-11-10',
            overdue: true,
          },
          latestNotice: {
            id: '99999999-9999-4999-8999-999999999999',
            title: 'Lift maintenance on Sunday',
            buildingId: '22222222-2222-4222-8222-222222222222',
            createdAt: '2026-11-05T08:00:00.000Z',
          },
          openRequests: [],
        };
      }
      if (path === '/api/leases/active') return activeLease;
      if (path === '/api/dues') {
        return { bills: [{ dueDate: '2026-11-10', overdue: true }], creditPoisha: 0, totalPoisha: 1647500 };
      }
      if (path.startsWith('/api/bills')) return [];
      return {};
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [], page: { nextCursor: null } }),
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('tenant-due-total')).toHaveTextContent('৳16,475');
    });
    expect(screen.getByTestId('tenant-overdue-badge')).toBeInTheDocument();
    expect(screen.getByTestId('tenant-pay-now')).toHaveTextContent(/pay now/i);
    expect(screen.getByTestId('tenant-paid-another-way')).toHaveTextContent(/paid another way/i);
    expect(screen.getByTestId('tenant-home-notice')).toHaveTextContent('Lift maintenance on Sunday');
  });

  it('shows All Paid state when tenant has zero dues', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/dashboard/tenant') {
        return {
          dues: {
            totalPoisha: 0,
            billCount: 0,
            nextDueDate: '2026-12-10',
            overdue: false,
          },
          latestNotice: null,
          openRequests: [],
        };
      }
      if (path === '/api/leases/active') return activeLease;
      if (path === '/api/dues') {
        return { bills: [], creditPoisha: 0, totalPoisha: 0 };
      }
      if (path.startsWith('/api/bills')) return [];
      return {};
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [], page: { nextCursor: null } }),
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/all paid/i)).toBeInTheDocument();
      expect(screen.getByTestId('tenant-next-bill-date')).toHaveTextContent(/10 Dec 2026/i);
    });
    expect(screen.queryByTestId('tenant-pay-now')).not.toBeInTheDocument();
  });
});
