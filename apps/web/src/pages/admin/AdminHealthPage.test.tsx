import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminHealthPage from './AdminHealthPage';
import * as ClientModule from '../../lib/api/client';

describe('AdminHealthPage', () => {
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
        <MemoryRouter>
          <AdminHealthPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it('renders health counts, job runs, failed outbox, flagged and stuck intents without money values', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({
      counts: {
        orgs: 12,
        suspendedOrgs: 1,
        outboxPending: 4,
        outboxFailed: 2,
      },
      jobRuns: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          orgId: null,
          name: 'generateBills',
          status: 'completed',
          attempts: 1,
          at: '2026-11-10T01:00:00.000Z',
          finishedAt: '2026-11-10T01:00:05.000Z',
        },
      ],
      failedOutbox: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          orgId: '33333333-3333-4333-8333-333333333333',
          name: 'email.bill_issued',
          status: 'failed',
          attempts: 5,
          at: '2026-11-10T02:00:00.000Z',
          finishedAt: null,
        },
      ],
      flaggedIntents: [],
      stuckIntents: [],
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('health-counts')).toHaveTextContent('12');
      expect(screen.getByTestId('health-job-runs')).toHaveTextContent('generateBills');
      expect(screen.getByTestId('health-failed-outbox')).toHaveTextContent('email.bill_issued');
    });

    expect(screen.getByTestId('health-flagged-intents')).toHaveTextContent(/no flagged payment intents/i);
    expect(screen.getByTestId('health-stuck-intents')).toHaveTextContent(/no stuck payment intents/i);
    expect(document.body.textContent ?? '').not.toMatch(/৳/);
  });
});
