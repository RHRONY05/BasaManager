import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RequestsPage from './RequestsPage';

vi.mock('../../app/RealtimeProvider', () => ({ useRealtimeRooms: vi.fn() }));
vi.mock('../../lib/router/preload', () => ({ preloadRoute: vi.fn().mockResolvedValue(undefined) }));

const emptyPage = (nextCursor: string | null) => ({ data: [], page: { nextCursor } });

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('tenant RequestsPage filters and paging', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn(async () => jsonResponse(emptyPage(null)));
    vi.stubGlobal('fetch', fetchSpy);
  });

  const renderPage = () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <RequestsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  const requestedUrls = () => fetchSpy.mock.calls.map((c) => String(c[0]));

  it('the Active chip fetches with active=true and no status=', async () => {
    renderPage();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /active/i }));

    await waitFor(() => expect(requestedUrls().some((u) => u.includes('active=true'))).toBe(true));
    const activeUrl = requestedUrls().find((u) => u.includes('active=true'))!;
    expect(activeUrl).not.toContain('status=');
  });

  it('shows Load more when the response has a nextCursor', async () => {
    fetchSpy.mockImplementation(async () =>
      jsonResponse({
        data: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            buildingId: '22222222-2222-4222-8222-222222222222',
            buildingName: 'Shanti Neer',
            unitId: '44444444-4444-4444-8444-444444444444',
            unitLabel: '4A',
            leaseId: '55555555-5555-4555-8555-555555555555',
            createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
            category: 'electrical',
            priority: 'urgent',
            title: 'Main switch sparking',
            description: 'Breaker panel sparks.',
            status: 'open',
            assignee: null,
            resolvedAt: null,
            closedAt: null,
            reopenCount: 0,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
            photoFileIds: [],
            canReopenUntil: null,
          },
        ],
        page: { nextCursor: 'cursor-2' },
      }),
    );
    renderPage();
    expect(await screen.findByRole('button', { name: /load more/i })).toBeTruthy();
  });
});
