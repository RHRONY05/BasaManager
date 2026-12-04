import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NotificationsPage from './NotificationsPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';

const notif1 = {
  id: '11111111-1111-4111-8111-111111111111',
  orgId: '22222222-2222-4222-8222-222222222222',
  type: 'bill.issued',
  title: 'November bill issued',
  body: 'Flat 4A bill is ready.',
  link: '/t/bills/b1',
  readAt: null,
  createdAt: '2026-11-01T10:00:00.000Z',
};

const notif2 = {
  id: '11111111-1111-4111-8111-111111111112',
  orgId: '22222222-2222-4222-8222-222222222222',
  type: 'notice.posted',
  title: 'Water tank cleaning',
  body: 'Friday 10 AM to 1 PM.',
  link: null,
  readAt: '2026-11-02T10:00:00.000Z',
  createdAt: '2026-11-02T10:00:00.000Z',
};

const notif3 = {
  id: '11111111-1111-4111-8111-111111111113',
  orgId: '22222222-2222-4222-8222-222222222222',
  type: 'payment.confirmed',
  title: 'Payment confirmed',
  body: 'Receipt ready.',
  link: '/t/bills/b2',
  readAt: null,
  createdAt: '2026-11-03T10:00:00.000Z',
};

describe('NotificationsPage', () => {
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
          <MemoryRouter initialEntries={['/notifications']}>
            <Routes>
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/t/bills/b1" element={<div>Target Bill Page</div>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows skeleton while loading, then empty state when no notifications', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({ count: 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [], page: { nextCursor: null } }),
      }),
    );

    const { container } = renderPage();
    expect(container.querySelector('[data-skeleton]')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/no notifications yet/i)).toBeInTheDocument();
    });
  });

  it('shows error state with retry and recovers on retry', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({ count: 0 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => ({
          error: { code: 'INTERNAL', message: 'Failed to load notifications', requestId: 'r-1' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [notif1], page: { nextCursor: null } }),
      });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to load notifications/i);
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(screen.getByText('November bill issued')).toBeInTheDocument();
    });
  });

  it('supports cursor pagination Load more, unread marker, row click navigation, and mark all read', async () => {
    let allMarkedRead = false;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/notifications/unread-count') return { count: allMarkedRead ? 0 : 2 };
      if (url.includes('/read-all') && opts?.method === 'POST') {
        allMarkedRead = true;
        return { updated: 2 };
      }
      if (url.includes('/read') && opts?.method === 'POST') {
        return { ...notif1, readAt: '2026-11-04T00:00:00.000Z' };
      }
      return { ok: true };
    });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('cursor=cursor-page-2')) {
        return {
          ok: true,
          json: async () => ({
            data: [notif3],
            page: { nextCursor: null },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: [allMarkedRead ? { ...notif1, readAt: '2026-11-04T00:00:00.000Z' } : notif1, notif2],
          page: { nextCursor: 'cursor-page-2' },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('November bill issued')).toBeInTheDocument();
      expect(screen.getByText('Water tank cleaning')).toBeInTheDocument();
    });

    // Unread marker class
    expect(screen.getByTestId(`notification-row-${notif1.id}`)).toHaveClass('list-row--unread');
    expect(screen.getByTestId(`notification-row-${notif2.id}`)).not.toHaveClass('list-row--unread');

    // Load more
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => {
      expect(screen.getByText('Payment confirmed')).toBeInTheDocument();
      expect(screen.getByText(/that's everything \(3\)/i)).toBeInTheDocument();
    });

    // Click row with null link -> does not navigate away
    fireEvent.click(screen.getByTestId(`notification-row-${notif2.id}`));
    expect(screen.getByText('Water tank cleaning')).toBeInTheDocument();

    // Click unread row with link -> marks read and navigates
    fireEvent.click(screen.getByTestId(`notification-row-${notif1.id}`));
    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/notifications/${notif1.id}/read`,
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.getByText('Target Bill Page')).toBeInTheDocument();
    });
  });

  it('marks all notifications read', async () => {
    let allMarkedRead = false;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/notifications/unread-count') return { count: allMarkedRead ? 0 : 2 };
      if (url.includes('/read-all') && opts?.method === 'POST') {
        allMarkedRead = true;
        return { updated: 2 };
      }
      return { ok: true };
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        ok: true,
        json: async () => ({
          data: [allMarkedRead ? { ...notif1, readAt: '2026-11-04T00:00:00.000Z' } : notif1, notif2],
          page: { nextCursor: null },
        }),
      })),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId(`notification-row-${notif1.id}`)).toHaveClass('list-row--unread');
    });

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/notifications/read-all',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.getByTestId(`notification-row-${notif1.id}`)).not.toHaveClass('list-row--unread');
    });
  });
});
