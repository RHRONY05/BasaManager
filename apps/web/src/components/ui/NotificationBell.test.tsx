import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NotificationBell } from './NotificationBell';
import { ToastProvider } from './Toast';
import * as ClientModule from '../../lib/api/client';

const sampleNotifications = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    orgId: '22222222-2222-4222-8222-222222222222',
    type: 'bill.issued',
    title: 'November bill issued',
    body: 'Your bill for Flat 4A is ৳16,475.',
    link: '/t/bills/b1',
    readAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
  },
  {
    id: '11111111-1111-4111-8111-111111111112',
    orgId: '22222222-2222-4222-8222-222222222222',
    type: 'payment.confirmed',
    title: 'Payment confirmed',
    body: 'Receipt BM-2026-0001 is ready.',
    link: null,
    readAt: '2026-11-02T10:00:00.000Z',
    createdAt: '2026-11-02T10:00:00.000Z',
  },
];

describe('NotificationBell', () => {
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

  const renderBell = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/t']}>
            <Routes>
              <Route path="/t" element={<NotificationBell />} />
              <Route path="/t/bills/b1" element={<div>Bill Page</div>} />
              <Route path="/notifications" element={<div>All Notifications Page</div>} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('renders unread count as sibling outside button and caps at 99+', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({ count: 125 });

    renderBell();

    await waitFor(() => {
      expect(screen.getByTestId('notification-bell-count')).toHaveTextContent('99+');
    });

    const btn = screen.getByTestId('notification-bell-button');
    const badge = screen.getByTestId('notification-bell-count');
    expect(btn).toHaveAttribute('aria-label', 'Notifications, 125 unread');
    expect(btn.contains(badge)).toBe(false);
    expect(badge).toHaveAttribute('aria-hidden', 'true');
  });

  it('hides count badge when unread count is 0', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({ count: 0 });

    renderBell();

    await waitFor(() => {
      expect(screen.getByTestId('notification-bell-button')).toHaveAttribute('aria-label', 'Notifications');
    });
    expect(screen.queryByTestId('notification-bell-count')).not.toBeInTheDocument();
  });

  it('toggles popover, closes on Escape and outside click, marks item read on click and navigates', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/notifications/unread-count') return { count: 1 };
      if (url.includes('/read') && opts?.method === 'POST') {
        return { ...sampleNotifications[0], readAt: '2026-11-03T00:00:00.000Z' };
      }
      return { ok: true };
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: sampleNotifications,
          page: { nextCursor: null },
        }),
      }),
    );

    renderBell();

    const btn = screen.getByTestId('notification-bell-button');
    fireEvent.click(btn);

    await waitFor(() => {
      expect(screen.getByTestId('notification-bell-popover')).toBeInTheDocument();
      expect(screen.getByText('November bill issued')).toBeInTheDocument();
    });

    // Escape closes
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('notification-bell-popover')).not.toBeInTheDocument();

    // Open again and outside click closes
    fireEvent.click(btn);
    await waitFor(() => {
      expect(screen.getByTestId('notification-bell-popover')).toBeInTheDocument();
    });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('notification-bell-popover')).not.toBeInTheDocument();

    // Open and click notification row -> marks read and navigates
    fireEvent.click(btn);
    await waitFor(() => {
      expect(screen.getByText('November bill issued')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('November bill issued'));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/notifications/11111111-1111-4111-8111-111111111111/read',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.getByText('Bill Page')).toBeInTheDocument();
    });
  });

  it('calls mark all read and links to /notifications', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/notifications/unread-count') return { count: 2 };
      if (url === '/api/notifications/read-all' && opts?.method === 'POST') return { updated: 2 };
      return { ok: true };
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: sampleNotifications,
          page: { nextCursor: null },
        }),
      }),
    );

    renderBell();

    fireEvent.click(screen.getByTestId('notification-bell-button'));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /mark all read/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/notifications/read-all',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    fireEvent.click(screen.getByRole('link', { name: /view all/i }));
    await waitFor(() => {
      expect(screen.getByText('All Notifications Page')).toBeInTheDocument();
    });
  });
});
