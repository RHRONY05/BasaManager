import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TodayPage from './TodayPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';

const reqLow = {
  id: '11111111-1111-4111-8111-111111111111',
  buildingId: '22222222-2222-4222-8222-222222222222',
  buildingName: 'Shanti Neer',
  unitId: '44444444-4444-4444-8444-444444444444',
  unitLabel: '2B',
  leaseId: '55555555-5555-4555-8555-555555555555',
  createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
  category: 'plumbing' as const,
  priority: 'low' as const,
  title: 'Low priority tap drip',
  description: 'Drips slowly',
  status: 'assigned' as const,
  assignee: { membershipId: '33333333-3333-4333-8333-333333333333', fullName: 'Jamal Uddin' },
  resolvedAt: null,
  closedAt: null,
  reopenCount: 0,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  photoFileIds: [],
  canReopenUntil: null,
};

const reqUrgent = {
  ...reqLow,
  id: '11111111-1111-4111-8111-111111111112',
  priority: 'urgent' as const,
  title: 'Urgent gas smell in kitchen',
  createdAt: '2026-11-02T10:00:00.000Z',
};

describe('TodayPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/c']}>
            <Routes>
              <Route path="/c" element={<TodayPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows readingsMissing and pendingClaims from GET /api/dashboard/caretaker and orders assigned requests with urgent first', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (String(url) === '/api/dashboard/caretaker') {
        return {
          readingsMissing: 3,
          pendingClaims: 2,
          myRequests: [],
        };
      }
      return [];
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [reqLow, reqUrgent], page: { nextCursor: null } }),
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('claims-count')).toHaveTextContent('2');
      expect(screen.getByTestId('readings-count')).toHaveTextContent('3');
      expect(screen.getByText('Urgent gas smell in kitchen')).toBeInTheDocument();
      expect(screen.getByText('Low priority tap drip')).toBeInTheDocument();
    });

    const rows = screen.getAllByTestId(/^request-row-/);
    expect(rows[0]).toHaveTextContent('Urgent gas smell in kitchen');
    expect(rows[1]).toHaveTextContent('Low priority tap drip');
  });

  it('shows empty state when caretaker has no assigned requests', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (String(url) === '/api/dashboard/caretaker') {
        return { readingsMissing: 0, pendingClaims: 0, myRequests: [] };
      }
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
      expect(screen.getByText(/no requests assigned to you right now/i)).toBeInTheDocument();
      expect(screen.getByText(/all meters read/i)).toBeInTheDocument();
    });
  });

  it('hides counts and requests active=true when caretaker dashboard fails', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (String(url) === '/api/dashboard/caretaker') throw new Error('dashboard down');
      return [];
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [reqLow], page: { nextCursor: null } }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('claims-error')).toBeInTheDocument();
      expect(screen.getByTestId('readings-error')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('claims-count')).not.toBeInTheDocument();
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('active=true');
    expect(url).toContain('assignedToMe=true');
  });

  it('renders Load more when the server has another page', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (String(url) === '/api/dashboard/caretaker') {
        return { readingsMissing: 0, pendingClaims: 0, myRequests: [] };
      }
      return [];
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [reqLow], page: { nextCursor: 'next' } }),
      }),
    );

    renderPage();

    expect(await screen.findByRole('button', { name: /load more/i })).toBeInTheDocument();
  });
});
