import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DashboardPage from './DashboardPage';
import * as AuthModule from '../../app/auth/AuthContext';
import * as ClientModule from '../../lib/api/client';

const buildingId = '22222222-2222-4222-8222-222222222222';
const reqUrgentId = '11111111-1111-4111-8111-111111111111';

const sampleBuilding = {
  id: buildingId,
  name: 'Shanti Neer',
  address: 'House 14, Road 3',
  area: 'Nasirabad',
  city: 'Chattogram',
  electricityRatePoisha: 900,
  billDay: 1,
  dueDay: 10,
  graceDays: 5,
  lateFeeType: 'none',
  lateFeeValue: 0,
  unitCount: 10,
  occupiedCount: 8,
};

const sampleDashboard = {
  month: '2026-11',
  billedPoisha: 15000000,
  collectedPoisha: 10000000,
  outstandingPoisha: 5000000,
  overdueCount: 2,
  occupancy: { occupiedUnits: 8, totalUnits: 10 },
  openRequests: { urgent: 1, normal: 2, low: 0, total: 3 },
  history: [
    { month: '2026-06', billedPoisha: 12000000, collectedPoisha: 12000000 },
    { month: '2026-07', billedPoisha: 12000000, collectedPoisha: 11400000 },
    { month: '2026-08', billedPoisha: 13000000, collectedPoisha: 13000000 },
    { month: '2026-09', billedPoisha: 14000000, collectedPoisha: 12600000 },
    { month: '2026-10', billedPoisha: 14000000, collectedPoisha: 14000000 },
    { month: '2026-11', billedPoisha: 15000000, collectedPoisha: 10000000 },
  ],
};

describe('DashboardPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u1',
        email: 'll@test.local',
        fullName: 'Farhana Chowdhury',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: 'm1',
          orgId: 'o1',
          orgName: 'Chowdhury Properties',
          role: 'landlord',
          status: 'active',
          orgStatus: 'active',
        },
      ],
      activeOrg: {
        membershipId: 'm1',
        orgId: 'o1',
        orgName: 'Chowdhury Properties',
        role: 'landlord',
        status: 'active',
        orgStatus: 'active',
      },
      role: 'landlord',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn(),
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/l']}>
          <Routes>
            <Route path="/l" element={<DashboardPage />} />
            <Route path="/l/billing" element={<div>Billing Page</div>} />
            <Route path="/l/payments" element={<div>Payments Page</div>} />
            <Route path="/l/maintenance" element={<div>Maintenance Page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it('shows first-run onboarding checklist when landlord has no buildings', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue([]);
    vi.stubGlobal('fetch', vi.fn());

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /getting started/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /add building/i })).toBeInTheDocument();
  });

  it('renders KPIs, 6-month chart with table toggle, and attention cards/lists when buildings exist', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/buildings') return [sampleBuilding];
      if (path.startsWith('/api/dashboard/landlord')) return sampleDashboard;
      if (path.startsWith('/api/bills')) return [{ id: 'bill-draft-1' }];
      if (path.startsWith('/api/payments')) {
        return [
          {
            id: 'pay-1',
            orgId: 'o1',
            leaseId: 'l1',
            amountPoisha: 1500000,
            method: 'bkash',
            status: 'pending_claim',
            reference: 'TRX9988',
            paidOn: '2026-11-05',
            submittedBy: 'u2',
            createdAt: '2026-11-05T10:00:00Z',
            updatedAt: '2026-11-05T10:00:00Z',
            tenantName: 'Nusrat Jahan',
            unitLabel: '4A',
          },
        ];
      }
      return [];
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            {
              id: reqUrgentId,
              buildingId,
              buildingName: 'Shanti Neer',
              unitId: '44444444-4444-4444-8444-444444444444',
              unitLabel: '4A',
              leaseId: '55555555-5555-4555-8555-555555555555',
              createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
              category: 'gas',
              priority: 'urgent',
              title: 'Gas leak near stove',
              description: 'Strong smell',
              status: 'open',
              assignee: null,
              resolvedAt: null,
              closedAt: null,
              reopenCount: 0,
              createdAt: '2026-11-01T10:00:00.000Z',
              updatedAt: '2026-11-01T10:00:00.000Z',
              photoFileIds: [],
              canReopenUntil: null,
            },
          ],
          page: { nextCursor: null },
        }),
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('kpi-billed')).toHaveTextContent('৳1,50,000');
      expect(screen.getByTestId('kpi-collected')).toHaveTextContent('৳1,00,000');
      expect(screen.getByTestId('kpi-outstanding')).toHaveTextContent('৳50,000');
      expect(screen.getByTestId('kpi-occupancy')).toHaveTextContent('80%');
    });

    expect(screen.getByTestId('needs-drafts')).toHaveTextContent(/1 draft bill waiting/i);
    expect(screen.getByTestId('needs-claims')).toHaveTextContent(/1 payment claim waiting/i);
    expect(screen.getByTestId('needs-requests')).toHaveTextContent(/3 open requests/i);
    expect(screen.getByText(/Nusrat Jahan · Unit 4A/i)).toBeInTheDocument();
    expect(screen.getByText('Gas leak near stove')).toBeInTheDocument();

    // Toggle chart to accessible table view
    fireEvent.click(screen.getByTestId('collection-chart-toggle'));
    expect(screen.getByRole('table', { name: /billed vs collected/i })).toBeInTheDocument();

    // Switch back to chart
    fireEvent.click(screen.getByTestId('collection-chart-toggle'));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('requests the shifted month when previous month button is clicked', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/buildings') return [sampleBuilding];
      if (path.startsWith('/api/dashboard/landlord')) return sampleDashboard;
      return [];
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
      expect(screen.getByTestId('kpi-billed')).toBeInTheDocument();
    });

    const initialCalls = apiSpy.mock.calls.filter(([u]) => String(u).includes('/api/dashboard/landlord'));
    const initialUrl = String(initialCalls[0]?.[0] ?? '');

    fireEvent.click(screen.getByTestId('month-prev'));

    await waitFor(() => {
      const nextCalls = apiSpy.mock.calls.filter(([u]) => String(u).includes('/api/dashboard/landlord'));
      expect(nextCalls.length).toBeGreaterThan(initialCalls.length);
      expect(String(nextCalls[nextCalls.length - 1]?.[0])).not.toBe(initialUrl);
    });
  });
});
