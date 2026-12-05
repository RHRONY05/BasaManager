import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import SuspendedPage from './SuspendedPage';
import * as AuthContextModule from '../../app/auth/AuthContext';

describe('SuspendedPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders suspended message with org name and Sign out button', () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u1',
        email: 'll@test.com',
        fullName: 'Landlord',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: 'm1',
          orgId: 'o1',
          orgName: 'Suspended Tower',
          role: 'landlord',
          status: 'active',
          orgStatus: 'suspended',
        },
      ],
      activeOrg: {
        membershipId: 'm1',
        orgId: 'o1',
        orgName: 'Suspended Tower',
        role: 'landlord',
        status: 'active',
        orgStatus: 'suspended',
      },
      role: 'landlord',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut,
    });

    render(
      <MemoryRouter>
        <SuspendedPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: /account is suspended/i })).toBeInTheDocument();
    expect(screen.getByText(/Suspended Tower/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('shows OrgSwitcher when user belongs to multiple organisations', () => {
    vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u1',
        email: 'll@test.com',
        fullName: 'Landlord',
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [
        {
          membershipId: 'm1',
          orgId: 'o1',
          orgName: 'Suspended Tower',
          role: 'landlord',
          status: 'active',
          orgStatus: 'suspended',
        },
        {
          membershipId: 'm2',
          orgId: 'o2',
          orgName: 'Active Heights',
          role: 'landlord',
          status: 'active',
          orgStatus: 'active',
        },
      ],
      activeOrg: {
        membershipId: 'm1',
        orgId: 'o1',
        orgName: 'Suspended Tower',
        role: 'landlord',
        status: 'active',
        orgStatus: 'suspended',
      },
      role: 'landlord',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn(),
    });

    render(
      <MemoryRouter>
        <SuspendedPage />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('org-switcher-button')).toBeInTheDocument();
  });
});
