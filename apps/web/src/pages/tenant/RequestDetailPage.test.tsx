import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RequestDetailPage from './RequestDetailPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';
import * as AuthModule from '../../app/auth/AuthContext';

const reqId = '11111111-1111-4111-8111-111111111111';

const resolvedDetail = {
  id: reqId,
  buildingId: '22222222-2222-4222-8222-222222222222',
  buildingName: 'Shanti Neer',
  unitId: '44444444-4444-4444-8444-444444444444',
  unitLabel: '4A',
  leaseId: '55555555-5555-4555-8555-555555555555',
  createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
  category: 'plumbing' as const,
  priority: 'normal' as const,
  title: 'Kitchen sink leaking',
  description: 'Water drips under the cabinet.',
  status: 'resolved' as const,
  assignee: { membershipId: '33333333-3333-4333-8333-333333333333', fullName: 'Jamal Uddin' },
  resolvedAt: '2026-11-08T10:00:00.000Z',
  closedAt: null,
  reopenCount: 0,
  createdAt: '2026-11-06T10:00:00.000Z',
  updatedAt: '2026-11-08T10:00:00.000Z',
  photoFileIds: [],
  canReopenUntil: '2026-11-15T10:00:00.000Z',
  events: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: 'created' as const,
      actor: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
      fromStatus: null,
      toStatus: 'open' as const,
      body: null,
      fileId: null,
      createdAt: '2026-11-06T10:00:00.000Z',
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      kind: 'status' as const,
      actor: { id: '99999999-9999-4999-8999-999999999999', fullName: 'Jamal Uddin' },
      fromStatus: 'in_progress' as const,
      toStatus: 'resolved' as const,
      body: 'Pipe replaced',
      fileId: null,
      createdAt: '2026-11-08T10:00:00.000Z',
    },
  ],
  allowedActions: ['close' as const, 'reopen' as const, 'comment' as const],
};

describe('RequestDetailPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: '66666666-6666-4666-8666-666666666666',
        email: 'tenant@test.local',
        fullName: 'Nusrat Jahan',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: '33333333-3333-4333-8333-333333333333',
          orgId: '88888888-8888-4888-8888-888888888888',
          orgName: 'Chowdhury Properties',
          role: 'tenant',
          status: 'active',
          orgStatus: 'active',
        },
      ],
      activeOrg: {
        membershipId: '33333333-3333-4333-8333-333333333333',
        orgId: '88888888-8888-4888-8888-888888888888',
        orgName: 'Chowdhury Properties',
        role: 'tenant',
        status: 'active',
        orgStatus: 'active',
      },
      role: 'tenant',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn(),
    });
  });

  const renderPage = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/t/requests/${reqId}`]}>
            <Routes>
              <Route path="/t/requests/:id" element={<RequestDetailPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows resolved close/reopen buttons only when allowed and submits comment optimistically', async () => {
    let closed = false;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === `/api/maintenance/${reqId}`) {
        return closed
          ? {
              ...resolvedDetail,
              status: 'closed',
              closedAt: '2026-11-08T12:00:00.000Z',
              allowedActions: ['comment'],
            }
          : resolvedDetail;
      }
      if (url === `/api/maintenance/${reqId}/comments` && opts?.method === 'POST') {
        return {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          kind: 'comment',
          actor: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
          fromStatus: null,
          toStatus: null,
          body: 'Checked, works fine!',
          fileId: null,
          createdAt: '2026-11-08T11:00:00.000Z',
        };
      }
      if (url === `/api/maintenance/${reqId}/status` && opts?.method === 'POST') {
        closed = true;
        return { ...resolvedDetail, status: 'closed' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('resolved-action-banner')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /yes, close request/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /still a problem, reopen/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start work/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/add a comment/i), {
      target: { value: 'Checked, works fine!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send comment/i }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/maintenance/${reqId}/comments`,
        expect.objectContaining({ method: 'POST', body: { body: 'Checked, works fine!' } }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /yes, close request/i }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/maintenance/${reqId}/status`,
        expect.objectContaining({ method: 'POST', body: { to: 'closed' } }),
      );
      expect(screen.queryByRole('button', { name: /yes, close request/i })).not.toBeInTheDocument();
    });
  });

  it('attributes auto-close timeline event to system actor instead of tenant', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === `/api/maintenance/${reqId}`) {
        return {
          ...resolvedDetail,
          status: 'closed',
          closedAt: '2026-11-15T10:00:00.000Z',
          allowedActions: [],
          events: [
            ...resolvedDetail.events,
            {
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              kind: 'status',
              actor: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
              fromStatus: 'resolved',
              toStatus: 'closed',
              body: 'Closed automatically after 7 days',
              fileId: null,
              createdAt: '2026-11-15T10:00:00.000Z',
            },
          ],
        };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Closed automatically after 7 days')).toBeInTheDocument();
    });

    expect(screen.getByText(/BasaManager/)).toBeInTheDocument();
  });
});
