import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NoticesPage from './NoticesPage';
import { ToastProvider } from '../../components/ui/Toast';
import * as AuthModule from '../../app/auth/AuthContext';
import * as ClientModule from '../../lib/api/client';

const BLD_ID = '11111111-1111-4111-8111-111111111111';
const NOTICE_ID = '22222222-2222-4222-8222-222222222222';

const sampleBuilding = {
  id: BLD_ID,
  orgId: '33333333-3333-4333-8333-333333333333',
  name: 'Shanti Neer',
  address: 'Road 3',
  area: 'Nasirabad',
  city: 'Chattogram',
  lat: null,
  lng: null,
  billDay: 1,
  dueDay: 10,
  graceDays: 2,
  lateFeeType: 'none',
  lateFeeValue: 0,
  electricityRatePoisha: 900,
  archivedAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  unitCount: 12,
  occupiedCount: 10,
  noticeCount: 0,
};

const sampleNotice = {
  id: NOTICE_ID,
  buildingId: BLD_ID,
  buildingName: 'Shanti Neer',
  title: 'Lift maintenance on Friday',
  body: '9 AM to 11 AM.',
  pinned: true,
  expiresAt: null,
  createdBy: {
    id: '44444444-4444-4444-8444-444444444444',
    fullName: 'Farhana Chowdhury',
  },
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

describe('Staff NoticesPage', () => {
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

  const renderPage = (role: 'landlord' | 'caretaker') => {
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u-1',
        email: `${role}@example.com`,
        fullName: 'Staff User',
        phone: null,
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [],
      activeOrg: {
        membershipId: '44444444-4444-4444-8444-444444444444',
        orgId: '33333333-3333-4333-8333-333333333333',
        orgName: 'Chowdhury Properties',
        role,
        status: 'active',
        orgStatus: 'active',
      },
      role,
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn().mockResolvedValue(undefined),
    });

    return render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MemoryRouter>
            <NoticesPage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
  };

  it('allows landlord to post and delete a notice', async () => {
    let deleted = false;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      if (url === '/api/buildings') return [sampleBuilding];
      if (url === '/api/notices' && opts?.method === 'POST') return sampleNotice;
      if (url === `/api/notices/${NOTICE_ID}` && opts?.method === 'DELETE') {
        deleted = true;
        return { deleted: true };
      }
      return {};
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => ({
        ok: true,
        json: async () => ({
          data: deleted ? [] : [sampleNotice],
          page: { nextCursor: null },
        }),
      })),
    );

    renderPage('landlord');

    await waitFor(() => {
      expect(screen.getByText('Lift maintenance on Friday')).toBeInTheDocument();
    });

    // Post a new notice from desktop composer
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Water tank cleaning' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Sunday 10 AM.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post notice' }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/notices',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            buildingId: BLD_ID,
            title: 'Water tank cleaning',
            body: 'Sunday 10 AM.',
          }),
        }),
      );
    });

    // Delete notice
    fireEvent.click(screen.getByTestId(`notice-actions-${NOTICE_ID}`));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(
      screen.getByRole('heading', { name: /Delete notice "Lift maintenance on Friday"\?/i }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Delete notice' }));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        `/api/notices/${NOTICE_ID}`,
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });

  it('hides delete action when signed in as caretaker', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === '/api/buildings') return [sampleBuilding];
      return {};
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [sampleNotice], page: { nextCursor: null } }),
      }),
    );

    renderPage('caretaker');

    await waitFor(() => {
      expect(screen.getByText('Lift maintenance on Friday')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId(`notice-actions-${NOTICE_ID}`));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
  });
});
