import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ReportsPage from './ReportsPage';
import * as ClientModule from '../../lib/api/client';

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const auth = vi.hoisted(() => ({ switchOrg: vi.fn(), activeOrgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
vi.mock('../../app/auth/AuthContext', () => ({
  useAuth: () => ({
    memberships: [
      { orgId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'landlord' },
      { orgId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role: 'landlord' },
    ],
    activeOrg: { orgId: auth.activeOrgId, role: 'landlord' },
    switchOrg: auth.switchOrg,
  }),
}));

const bldId = '22222222-2222-4222-8222-222222222222';
const leaseId = '55555555-5555-4555-8555-555555555555';
const fileId = '99999999-9999-4999-8999-999999999999';
const leaseFileId = '88888888-8888-4888-8888-888888888888';

describe('ReportsPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    auth.switchOrg.mockClear();
    auth.activeOrgId = ORG_A;
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  const renderPage = (entry = '/l/reports') =>
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[entry]}>
          <ReportsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it('shows Rendering... while polling /api/files/:id/url then Download PDF when ready', async () => {
    let urlCalls = 0;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      const path = String(url);
      if (path === '/api/buildings') {
        return [{ id: bldId, name: 'Shanti Neer' }];
      }
      if (path === '/api/leases') {
        return [
          {
            id: leaseId,
            unit: { label: '4A', buildingName: 'Shanti Neer' },
            tenants: [{ fullName: 'Nusrat Jahan', isPrimary: true }],
          },
        ];
      }
      if (path === '/api/reports/statements' && opts?.method === 'POST') {
        return { fileId };
      }
      if (path.startsWith(`/api/files/${fileId}/url`)) {
        urlCalls += 1;
        if (urlCalls === 1) {
          return { status: 'rendering' };
        }
        return { url: 'https://files.example.test/statement.pdf', expiresAt: '2026-12-01T00:05:00Z' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('generate-building-statement')).toBeEnabled();
    });

    fireEvent.click(screen.getByTestId('generate-building-statement'));

    await waitFor(() => {
      expect(screen.getByTestId('building-statement-status')).toHaveTextContent(/rendering/i);
    });

    expect(apiSpy).toHaveBeenCalledWith(
      '/api/reports/statements',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ buildingId: bldId }),
      }),
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('download-building-statement')).toHaveAttribute(
          'href',
          'https://files.example.test/statement.pdf',
        );
      },
      { timeout: 3000 },
    );
  });

  it('validates lease statement date range and posts leaseId + from + to', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, opts) => {
      const path = String(url);
      if (path === '/api/buildings') return [{ id: bldId, name: 'Shanti Neer' }];
      if (path === '/api/leases') {
        return [
          {
            id: leaseId,
            unit: { label: '4A', buildingName: 'Shanti Neer' },
            tenants: [{ fullName: 'Nusrat Jahan', isPrimary: true }],
          },
        ];
      }
      if (path === '/api/reports/statements' && opts?.method === 'POST') {
        return { fileId: leaseFileId };
      }
      if (path.startsWith(`/api/files/${leaseFileId}/url`)) {
        return { url: 'https://files.example.test/lease-statement.pdf', expiresAt: '2026-12-01T00:05:00Z' };
      }
      return {};
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('generate-lease-statement')).toBeEnabled();
    });

    // Invalid range: from > to
    fireEvent.change(screen.getByLabelText(/from date/i), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText(/to date/i), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByTestId('generate-lease-statement'));

    expect(await screen.findByText(/end date must be on or after start date/i)).toBeInTheDocument();

    // Valid range
    fireEvent.change(screen.getByLabelText(/from date/i), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText(/to date/i), { target: { value: '2026-11-15' } });
    fireEvent.click(screen.getByTestId('generate-lease-statement'));

    await waitFor(() => {
      expect(apiSpy).toHaveBeenCalledWith(
        '/api/reports/statements',
        expect.objectContaining({
          method: 'POST',
          body: { leaseId, from: '2026-10-01', to: '2026-11-15' },
        }),
      );
      expect(screen.getByTestId('download-lease-statement')).toHaveAttribute(
        'href',
        'https://files.example.test/lease-statement.pdf',
      );
    });
  });

  it('review B1: /l/reports?statement=<fileId> polls that file and offers its download without generating', async () => {
    let urlCalls = 0;
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/buildings' || path === '/api/leases') return [];
      if (path.startsWith(`/api/files/${fileId}/url`)) {
        urlCalls += 1;
        if (urlCalls === 1) return { status: 'rendering' };
        return { url: 'https://files.example.test/monthly.pdf', expiresAt: '2026-12-01T00:05:00Z' };
      }
      return {};
    });

    renderPage(`/l/reports?statement=${fileId}`);

    await waitFor(() => {
      expect(screen.getByTestId('linked-statement')).toHaveTextContent(/rendering/i);
    });
    await waitFor(
      () => {
        expect(screen.getByTestId('download-linked-statement')).toHaveAttribute(
          'href',
          'https://files.example.test/monthly.pdf',
        );
      },
      { timeout: 3000 },
    );
    expect(apiSpy).not.toHaveBeenCalledWith('/api/reports/statements', expect.anything());
  });

  it('ignores a malformed ?statement= value', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue([]);
    renderPage('/l/reports?statement=not-a-uuid');
    await waitFor(() => expect(apiSpy).toHaveBeenCalled());
    expect(screen.queryByTestId('linked-statement')).toBeNull();
    expect(apiSpy).not.toHaveBeenCalledWith(expect.stringContaining('/api/files/'), expect.anything());
  });

  it('review round 2: ?org=<orgId> of another membership switches to it and holds the poll until then', async () => {
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue([]);
    renderPage(`/l/reports?statement=${fileId}&org=${ORG_B}`);
    await waitFor(() => expect(auth.switchOrg).toHaveBeenCalledWith(ORG_B));
    expect(apiSpy).not.toHaveBeenCalledWith(expect.stringContaining('/api/files/'), expect.anything());
  });

  it('review round 2: ?org= of an organisation the user is not a member of is ignored', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue([]);
    renderPage(`/l/reports?statement=${fileId}&org=cccccccc-cccc-4ccc-8ccc-cccccccccccc`);
    await waitFor(() => expect(screen.getByTestId('linked-statement')).toBeInTheDocument());
    expect(auth.switchOrg).not.toHaveBeenCalled();
  });

  it('review round 2: a retired (404) statement file shows "render failed" and stops polling', async () => {
    let urlCalls = 0;
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path.startsWith(`/api/files/${fileId}/url`)) {
        urlCalls += 1;
        throw new Error('File not found');
      }
      return [];
    });
    renderPage(`/l/reports?statement=${fileId}`);
    await waitFor(() =>
      expect(screen.getByTestId('linked-statement')).toHaveTextContent(/could not prepare/i),
    );
    await new Promise((r) => setTimeout(r, 1300));
    expect(urlCalls).toBe(1);
  });
});
