import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OrgSwitcher } from './OrgSwitcher';
import { AuthProvider, useAuth } from '../../app/auth/AuthContext';
import * as ClientModule from '../../lib/api/client';

describe('OrgSwitcher', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
  });

  it('hides the interactive switcher menu when user has only one membership', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'landlord@test.com',
        fullName: 'Landlord User',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          orgId: 'org-single',
          orgName: 'Single Property Org',
          role: 'landlord',
          status: 'active',
          orgStatus: 'active',
        },
      ],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={['/l']}>
            <OrgSwitcher />
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    // Shows static org display
    await waitFor(() => {
      expect(screen.getByTestId('org-display')).toBeInTheDocument();
      expect(screen.getByText('Single Property Org')).toBeInTheDocument();
    });

    // The interactive dropdown button is NOT rendered
    expect(screen.queryByTestId('org-switcher-button')).not.toBeInTheDocument();
  });

  it('renders dropdown menu with multiple memberships and switching clears cache and navigates to homeFor(role)', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'multi@test.com',
        fullName: 'Multi Role User',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          orgId: 'org-1',
          orgName: 'Chowdhury Properties',
          role: 'landlord',
          status: 'active',
          orgStatus: 'active',
        },
        {
          orgId: 'org-2',
          orgName: 'Green View Flat',
          role: 'tenant',
          status: 'active',
          orgStatus: 'active',
        },
      ],
    });

    const clearSpy = vi.spyOn(queryClient, 'clear');

    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={['/l']}>
            <OrgSwitcher />
            <Routes>
              <Route path="/l" element={<div>Landlord Home</div>} />
              <Route path="/t" element={<div>Tenant Home</div>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('org-switcher-button')).toBeInTheDocument();
      expect(screen.getByText('Chowdhury Properties')).toBeInTheDocument();
    });

    // Open dropdown
    fireEvent.click(screen.getByTestId('org-switcher-button'));

    await waitFor(() => {
      expect(screen.getByTestId('org-switcher-menu')).toBeInTheDocument();
      expect(screen.getByText('Green View Flat')).toBeInTheDocument();
    });

    // Switch to Tenant Org
    fireEvent.click(screen.getByText('Green View Flat'));

    await waitFor(() => {
      // Query cache must be cleared
      expect(clearSpy).toHaveBeenCalled();
      // Active org in storage updated
      expect(localStorage.getItem('bm.activeOrg')).toBe('org-2');
      // Navigated to tenant home (/t)
      expect(screen.getByText('Tenant Home')).toBeInTheDocument();
    });
  });

  describe('review round 2: platform admin', () => {
    const adminUser = {
      id: 'admin-1',
      email: 'root@test.com',
      fullName: 'Root',
      emailVerified: true,
      isPlatformAdmin: true,
    };
    const m = (orgId: string, orgName: string, role: 'landlord' | 'tenant') => ({
      orgId,
      orgName,
      role,
      status: 'active',
      orgStatus: 'active',
    });

    function RoleProbe() {
      const { role } = useAuth();
      return <div data-testid="role">{role}</div>;
    }

    async function setup(memberships: ReturnType<typeof m>[]) {
      vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({ user: adminUser, memberships });
      render(
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <MemoryRouter initialEntries={['/a']}>
              <OrgSwitcher />
              <RoleProbe />
              <Routes>
                <Route path="/a" element={<div>Admin Home</div>} />
                <Route path="/l" element={<div>Landlord Home</div>} />
                <Route path="/t" element={<div>Tenant Home</div>} />
              </Routes>
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('org-switcher-button')).toBeInTheDocument());
    }

    it('with ONE membership still shows the menu, can pick the org (role landlord) and go back to the admin console', async () => {
      await setup([m('org-1', 'Only Org', 'landlord')]);
      expect(screen.getByTestId('role')).toHaveTextContent('admin');

      fireEvent.click(screen.getByTestId('org-switcher-button'));
      fireEvent.click(screen.getByRole('option', { name: /Only Org/ }));
      await waitFor(() => {
        expect(screen.getByTestId('role')).toHaveTextContent('landlord');
        expect(screen.getByText('Landlord Home')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('org-switcher-button'));
      fireEvent.click(screen.getByTestId('org-switcher-admin'));
      await waitFor(() => {
        expect(screen.getByTestId('role')).toHaveTextContent('admin');
        expect(screen.getByText('Admin Home')).toBeInTheDocument();
      });
    });

    it('with TWO memberships lists both orgs plus the Admin console entry', async () => {
      await setup([m('org-1', 'First Org', 'landlord'), m('org-2', 'Second Org', 'tenant')]);
      fireEvent.click(screen.getByTestId('org-switcher-button'));
      expect(screen.getByRole('option', { name: /First Org/ })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: /Second Org/ })).toBeInTheDocument();
      expect(screen.getByTestId('org-switcher-admin')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('option', { name: /Second Org/ }));
      await waitFor(() => {
        expect(screen.getByTestId('role')).toHaveTextContent('tenant');
        expect(screen.getByText('Tenant Home')).toBeInTheDocument();
      });
    });

    it('a non-admin with one membership still gets no Admin console entry', async () => {
      vi.spyOn(ClientModule, 'apiFetch').mockResolvedValue({
        user: { ...adminUser, isPlatformAdmin: false },
        memberships: [m('org-1', 'Only Org', 'landlord')],
      });
      render(
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <MemoryRouter>
              <OrgSwitcher />
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('org-display')).toBeInTheDocument());
      expect(screen.queryByTestId('org-switcher-admin')).toBeNull();
    });
  });
});
