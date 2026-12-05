import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MaintenancePage from './MaintenancePage';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';
import * as AuthModule from '../../app/auth/AuthContext';

const buildingId = '22222222-2222-4222-8222-222222222222';
const caretakerMembershipId = '33333333-3333-4333-8333-333333333333';
const landlordMembershipId = '33333333-3333-4333-8333-333333333334';
const reqOpenId = '11111111-1111-4111-8111-111111111111';
const reqAssignedId = '11111111-1111-4111-8111-111111111112';

const baseRequestOpen = {
  id: reqOpenId,
  buildingId,
  buildingName: 'Shanti Neer',
  unitId: '44444444-4444-4444-8444-444444444444',
  unitLabel: '4A',
  leaseId: '55555555-5555-4555-8555-555555555555',
  createdBy: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
  category: 'plumbing' as const,
  priority: 'urgent' as const,
  title: 'Kitchen sink leaking',
  description: 'Water drips under the cabinet.',
  status: 'open' as const,
  assignee: null,
  resolvedAt: null,
  closedAt: null,
  reopenCount: 0,
  createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  updatedAt: new Date().toISOString(),
  photoFileIds: [],
  canReopenUntil: null,
};

const baseRequestAssigned = {
  ...baseRequestOpen,
  id: reqAssignedId,
  title: 'Stair light out',
  priority: 'normal' as const,
  status: 'assigned' as const,
  assignee: { membershipId: caretakerMembershipId, fullName: 'Jamal Uddin' },
};

describe('MaintenancePage', () => {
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
        id: '77777777-7777-4777-8777-777777777777',
        email: 'landlord@test.local',
        fullName: 'Farhana Chowdhury',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: landlordMembershipId,
          orgId: '88888888-8888-4888-8888-888888888888',
          orgName: 'Chowdhury Properties',
          role: 'landlord',
          status: 'active',
          orgStatus: 'active',
        },
      ],
      activeOrg: {
        membershipId: landlordMembershipId,
        orgId: '88888888-8888-4888-8888-888888888888',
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

  const renderPage = (initialPath = '/l/maintenance') =>
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
              <Route path="/l/maintenance" element={<MaintenancePage />} />
              <Route path="/c/maintenance" element={<MaintenancePage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

  it('shows skeleton while loading, then empty state when no requests', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === '/api/buildings') return [];
      if (url === '/api/org/members') return [];
      return {};
    });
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
      expect(screen.getByText(/no maintenance requests/i)).toBeInTheDocument();
    });
  });

  it('shows error state with retry and recovers', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === '/api/buildings') return [];
      if (url === '/api/org/members') return [];
      return {};
    });

    let shouldFail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (shouldFail) {
          return {
            ok: false,
            status: 500,
            statusText: 'Server Error',
            json: async () => ({
              error: { code: 'INTERNAL', message: 'Failed to load requests', requestId: 'r-1' },
            }),
          };
        }
        const isClosed = String(url).includes('status=closed');
        return {
          ok: true,
          json: async () => ({
            data: isClosed ? [] : [baseRequestOpen],
            page: { nextCursor: null },
          }),
        };
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to load requests/i);
    });

    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(screen.getAllByText('Kitchen sink leaking').length).toBeGreaterThan(0);
    });
  });

  it('shows ErrorState with retry when the active query fails even if closed succeeds', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === '/api/buildings') return [];
      if (url === '/api/org/members') return [];
      return {};
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (!String(url).includes('status=closed')) {
          return {
            ok: false,
            status: 500,
            statusText: 'Server Error',
            json: async () => ({
              error: { code: 'INTERNAL', message: 'Active load failed', requestId: 'r-2' },
            }),
          };
        }
        return { ok: true, json: async () => ({ data: [], page: { nextCursor: null } }) };
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/active load failed/i);
    });
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText(/no maintenance requests/i)).not.toBeInTheDocument();
  });

  it('renders board columns, opens drawer, shows only allowedActions, and transitions status', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/buildings') {
        return [
          {
            id: buildingId,
            name: 'Shanti Neer',
            address: 'Road 3',
            area: 'Nasirabad',
            city: 'Chattogram',
            billDay: 1,
            dueDay: 10,
            graceDays: 0,
            lateFeeType: 'none',
            lateFeeValue: 0,
            electricityRatePoisha: 900,
          },
        ];
      }
      if (url === '/api/org/members') {
        return [
          {
            id: caretakerMembershipId,
            userId: '99999999-9999-4999-8999-999999999999',
            role: 'caretaker',
            status: 'active',
            buildingIds: [buildingId],
            user: { fullName: 'Jamal Uddin', email: 'jamal@test.local' },
          },
        ];
      }
      if (url === `/api/maintenance/${reqAssignedId}`) {
        return {
          ...baseRequestAssigned,
          events: [
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              kind: 'created',
              actor: { id: '66666666-6666-4666-8666-666666666666', fullName: 'Nusrat Jahan' },
              fromStatus: null,
              toStatus: 'open',
              body: null,
              fileId: null,
              createdAt: baseRequestAssigned.createdAt,
            },
          ],
          allowedActions: ['assign', 'start', 'comment'],
        };
      }
      if (url === `/api/maintenance/${reqAssignedId}/status` && opts?.method === 'POST') {
        return { ...baseRequestAssigned, status: 'in_progress' };
      }
      if (url === `/api/maintenance/${reqAssignedId}/comments` && opts?.method === 'POST') {
        return {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          kind: 'comment',
          actor: { id: '77777777-7777-4777-8777-777777777777', fullName: 'Farhana Chowdhury' },
          fromStatus: null,
          toStatus: null,
          body: 'Plumber coming tomorrow',
          fileId: null,
          createdAt: new Date().toISOString(),
        };
      }
      return {};
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        const isClosed = String(url).includes('status=closed');
        return {
          ok: true,
          json: async () => ({
            data: isClosed ? [] : [baseRequestOpen, baseRequestAssigned],
            page: { nextCursor: isClosed ? 'cursor-closed-2' : null },
          }),
        };
      }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId(`request-card-${reqAssignedId}`)).toBeInTheDocument();
    });
    expect(screen.getByText(/2 open across 1 building$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show more/i })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`request-card-${reqAssignedId}`));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /start work/i })).toBeInTheDocument();
    });

    // Disallowed transition buttons are never rendered
    expect(screen.queryByRole('button', { name: /mark resolved/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close request/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /start work/i }));
    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/maintenance/${reqAssignedId}/status`,
        expect.objectContaining({ method: 'POST', body: { to: 'in_progress' } }),
      );
    });

    const commentInput = screen.getByPlaceholderText(/write a comment/i);
    fireEvent.change(commentInput, { target: { value: 'Plumber coming tomorrow' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/maintenance/${reqAssignedId}/comments`,
        expect.objectContaining({ method: 'POST', body: { body: 'Plumber coming tomorrow' } }),
      );
    });
  });

  it('does not fetch /api/org/members when signed in as caretaker, opens via ?request=, and supports Assign to me', async () => {
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: '99999999-9999-4999-8999-999999999999',
        email: 'caretaker@test.local',
        fullName: 'Jamal Uddin',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: caretakerMembershipId,
          orgId: '88888888-8888-4888-8888-888888888888',
          orgName: 'Chowdhury Properties',
          role: 'caretaker',
          status: 'active',
          orgStatus: 'active',
        },
      ],
      activeOrg: {
        membershipId: caretakerMembershipId,
        orgId: '88888888-8888-4888-8888-888888888888',
        orgName: 'Chowdhury Properties',
        role: 'caretaker',
        status: 'active',
        orgStatus: 'active',
      },
      role: 'caretaker',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn(),
    });

    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/buildings') return [];
      if (url === `/api/maintenance/${reqOpenId}`) {
        return {
          ...baseRequestOpen,
          events: [],
          allowedActions: ['assign', 'start', 'comment'],
        };
      }
      if (url === `/api/maintenance/${reqAssignedId}`) {
        return {
          ...baseRequestAssigned,
          events: [],
          allowedActions: ['assign', 'start', 'comment'],
        };
      }
      if (url === `/api/maintenance/${reqOpenId}/assign` && opts?.method === 'POST') {
        return {
          ...baseRequestOpen,
          status: 'assigned',
          assignee: { membershipId: caretakerMembershipId, fullName: 'Jamal Uddin' },
        };
      }
      return {};
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        const isClosed = String(url).includes('status=closed');
        return {
          ok: true,
          json: async () => ({
            data: isClosed ? [] : [baseRequestOpen, baseRequestAssigned],
            page: { nextCursor: null },
          }),
        };
      }),
    );

    renderPage(`/c/maintenance?request=${reqOpenId}`);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /assign to me/i })).toBeInTheDocument();
    });

    expect(apiSpy).not.toHaveBeenCalledWith('/api/org/members');
    expect(screen.queryByLabelText(/assigned to/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /assign to me/i }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/maintenance/${reqOpenId}/assign`,
        expect.objectContaining({ method: 'POST', body: { membershipId: caretakerMembershipId } }),
      );
    });

    // Opening a request already assigned to this caretaker does not render Assign to me
    fireEvent.click(screen.getByTestId(`request-card-${reqAssignedId}`));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Stair light out' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /assign to me/i })).not.toBeInTheDocument();
  });

  describe('closed query failure (#39)', () => {
    const stubClosedFailure = () => {
      vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
        if (url === '/api/buildings') return [];
        if (url === '/api/org/members') return [];
        return {};
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(async (url: string) => {
          if (String(url).includes('status=closed')) {
            return {
              ok: false,
              status: 500,
              statusText: 'Server Error',
              json: async () => ({
                error: { code: 'INTERNAL', message: 'Closed failed', requestId: 'r-3' },
              }),
            };
          }
          return { ok: true, json: async () => ({ data: [], page: { nextCursor: null } }) };
        }),
      );
    };

    it('shows the closed error and retry instead of the empty state when no active requests', async () => {
      stubClosedFailure();
      renderPage();

      await waitFor(() => {
        expect(screen.getAllByText(/couldn't load closed requests/i).length).toBeGreaterThan(0);
      });
      expect(screen.getAllByRole('button', { name: /retry/i }).length).toBeGreaterThan(0);
    });

    it('shows ErrorState with retry on the mobile Closed chip', async () => {
      stubClosedFailure();
      renderPage();

      await waitFor(() => {
        expect(screen.getAllByText(/couldn't load closed requests/i).length).toBeGreaterThan(0);
      });
      fireEvent.click(screen.getByRole('button', { name: /^closed/i }));
      await waitFor(() => {
        expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(2);
      });
      expect(screen.queryByText(/no maintenance requests/i)).not.toBeInTheDocument();
    });
  });
});
