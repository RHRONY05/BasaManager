import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AccountPage from './AccountPage';
import { AuthProvider } from '../../app/auth/AuthContext';
import { ToastProvider } from '../../components/ui/Toast';
import * as ClientModule from '../../lib/api/client';
import * as PushModule from '../../lib/push';

const mockMe = {
  user: {
    id: 'user-1',
    email: 'landlord@test.com',
    fullName: 'Farhana Chowdhury',
    phone: '+880 1711-234567',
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
  ],
};

const mockSessions = [
  {
    id: 'sess-current',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
    ip: '103.23.45.67',
    createdAt: '2026-11-08T10:00:00Z',
    current: true,
  },
  {
    id: 'sess-other',
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0 Mobile',
    ip: '103.23.45.99',
    createdAt: '2026-11-07T12:00:00Z',
    current: false,
  },
];

const mockPreferences = [
  {
    type: 'bill.issued',
    inApp: true,
    email: true,
    push: true,
    locked: false,
  },
  {
    type: 'user.security_alert',
    inApp: true,
    email: true,
    push: false,
    locked: true,
  },
];

const mockPublicConfig = {
  appEnv: 'test',
  sentryDsn: null,
  vapidPublicKey: 'SGVsbG8h',
};

describe('AccountPage', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me' && (!options || options.method === 'GET' || !options.method)) {
        return mockMe;
      }
      if (path === '/api/me/sessions' && (!options || options.method === 'GET' || !options.method)) {
        return mockSessions;
      }
      if (
        path === '/api/notification-preferences' &&
        (!options || options.method === 'GET' || !options.method)
      ) {
        return mockPreferences;
      }
      if (path === '/api/public-config') {
        return mockPublicConfig;
      }
      return { ok: true };
    });
  });

  const renderAccount = (initialEntries = ['/account']) => {
    return render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={initialEntries}>
              <Routes>
                <Route path="/account" element={<AccountPage />} />
                <Route path="/login" element={<div>Login Page</div>} />
                <Route path="/" element={<div>Home Landing Page</div>} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </AuthProvider>
      </QueryClientProvider>,
    );
  };

  it('renders profile and saves updated details with success toast', async () => {
    const fetchSpy = vi.spyOn(ClientModule, 'apiFetch');

    renderAccount();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toHaveValue('Farhana Chowdhury');
    });

    const nameInput = screen.getByLabelText(/full name/i);
    const phoneInput = screen.getByLabelText(/phone/i);

    fireEvent.change(nameInput, { target: { value: 'Farhana Updated' } });
    fireEvent.change(phoneInput, { target: { value: '+880 1811-999999' } });

    const saveBtn = screen.getByRole('button', { name: /save profile/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/me', {
        method: 'PATCH',
        body: {
          fullName: 'Farhana Updated',
          phone: '+880 1811-999999',
        },
      });
      expect(screen.getByText(/profile updated successfully/i)).toBeInTheDocument();
    });
  });

  it('maps INVALID_CREDENTIALS error to inline error on current password field', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me' && (!options || options.method === 'GET' || !options.method)) {
        return mockMe;
      }
      if (path === '/api/me/sessions') {
        return mockSessions;
      }
      if (path === '/api/notification-preferences') {
        return mockPreferences;
      }
      if (path === '/api/public-config') {
        return mockPublicConfig;
      }
      if (path === '/api/me/change-password') {
        throw new ClientModule.ApiRequestError(
          400,
          'INVALID_CREDENTIALS',
          'Invalid current password',
          'req-cp',
        );
      }
      return { ok: true };
    });

    renderAccount();

    await waitFor(() => {
      expect(screen.getByLabelText(/current password/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/current password/i), {
      target: { value: 'wrongpassword' },
    });
    fireEvent.change(screen.getByLabelText(/new password/i), {
      target: { value: 'brandnewpass123' },
    });

    const changeBtn = screen.getByRole('button', { name: /change password/i });
    fireEvent.click(changeBtn);

    await waitFor(() => {
      expect(screen.getByText(/current password is incorrect/i)).toBeInTheDocument();
    });
  });

  it('revokes a session after confirmation dialog', async () => {
    const fetchSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me' && (!options || options.method === 'GET' || !options.method)) {
        return mockMe;
      }
      if (path === '/api/me/sessions' && (!options || options.method === 'GET' || !options.method)) {
        return mockSessions;
      }
      if (path === '/api/notification-preferences') {
        return mockPreferences;
      }
      if (path === '/api/public-config') {
        return mockPublicConfig;
      }
      if (path === '/api/me/sessions/sess-other' && options?.method === 'DELETE') {
        return { ok: true };
      }
      return { ok: true };
    });

    renderAccount();

    await waitFor(() => {
      expect(screen.getByText(/chrome on android/i)).toBeInTheDocument();
    });

    // Only non-current session has "Sign out" button
    const signOutBtn = screen.getByRole('button', { name: /^sign out$/i });
    fireEvent.click(signOutBtn);

    // Confirm dialog should appear
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByText(/sign out of this device\?/i)).toBeInTheDocument();
    });

    const confirmBtn = screen.getByRole('button', { name: /sign out device/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/me/sessions/sess-other', {
        method: 'DELETE',
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByText(/device signed out/i)).toBeInTheDocument();
    });
  });

  it('signs out everywhere and navigates to /login', async () => {
    const fetchSpy = vi.spyOn(ClientModule, 'apiFetch');

    renderAccount();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign out everywhere/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /sign out everywhere/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/auth/logout-all', {
        method: 'POST',
      });
      expect(screen.getByText(/login page/i)).toBeInTheDocument();
    });
  });

  it('delete dialog requires typed DELETE and handles LANDLORD_MUST_TRANSFER', async () => {
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me' && (!options || options.method === 'GET' || !options.method)) {
        return mockMe;
      }
      if (path === '/api/me/sessions') {
        return mockSessions;
      }
      if (path === '/api/notification-preferences') {
        return mockPreferences;
      }
      if (path === '/api/public-config') {
        return mockPublicConfig;
      }
      if (path === '/api/me' && options?.method === 'DELETE') {
        throw new ClientModule.ApiRequestError(
          409,
          'LANDLORD_MUST_TRANSFER',
          'Landlord must transfer organisation',
          'req-del',
        );
      }
      return { ok: true };
    });

    renderAccount();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /delete my account/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /delete my account/i }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    const confirmInput = screen.getByLabelText(/type delete below/i);
    const passwordInput = screen.getByLabelText(/enter your password/i);
    const deleteBtn = screen.getByRole('button', { name: /^delete account$/i });

    // Both empty: disabled
    expect(deleteBtn).toBeDisabled();

    // Password entered, confirmation empty: disabled
    fireEvent.change(passwordInput, { target: { value: 'password123' } });
    expect(deleteBtn).toBeDisabled();

    // Wrong confirmation word: disabled
    fireEvent.change(confirmInput, { target: { value: 'delete' } });
    expect(deleteBtn).toBeDisabled();

    // Exact DELETE typed: enabled
    fireEvent.change(confirmInput, { target: { value: 'DELETE' } });
    expect(deleteBtn).toBeEnabled();

    // Click confirm delete -> API throws LANDLORD_MUST_TRANSFER
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(
        screen.getByText(
          /as the landlord, you must first hand over or close your organisations before deleting your account/i,
        ),
      ).toBeInTheDocument();
    });
  });

  it('renders notification preferences grid, toggles unlocked switches, and blocks locked switches', async () => {
    const fetchSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me') return mockMe;
      if (path === '/api/me/sessions') return mockSessions;
      if (path === '/api/public-config') return mockPublicConfig;
      if (path === '/api/notification-preferences' && options?.method === 'PUT') {
        return [{ ...mockPreferences[0]!, email: false }, mockPreferences[1]!];
      }
      if (path === '/api/notification-preferences') return mockPreferences;
      return { ok: true };
    });

    renderAccount();

    await waitFor(() => {
      expect(screen.getAllByText('Bill issued').length).toBeGreaterThan(0);
    });

    // Locked switch should have aria-disabled="true" and clicking does not call PUT
    const lockedSwitches = screen.getAllByRole('switch', {
      name: /security alerts, email, locked/i,
    });
    expect(lockedSwitches[0]).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(lockedSwitches[0]!);
    expect(fetchSpy).not.toHaveBeenCalledWith(
      '/api/notification-preferences',
      expect.objectContaining({ method: 'PUT' }),
    );

    // Unlocked switch toggles optimistically and calls PUT
    const billEmailSwitches = screen.getAllByRole('switch', {
      name: /bill issued, email/i,
    });
    expect(billEmailSwitches[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(billEmailSwitches[0]!);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/notification-preferences',
        expect.objectContaining({
          method: 'PUT',
          body: {
            preferences: [{ type: 'bill.issued', channel: 'email', enabled: false }],
          },
        }),
      );
    });
  });

  it('shows device push toggle and enables push on click', async () => {
    vi.spyOn(PushModule, 'isIosSafariNotStandalone').mockReturnValue(false);
    vi.spyOn(PushModule, 'isPushSupported').mockReturnValue(true);
    vi.spyOn(PushModule, 'getCurrentPushSubscription').mockResolvedValue(null);
    vi.spyOn(PushModule, 'subscribeToPush').mockResolvedValue({
      endpoint: 'https://push.example.com/sub/1',
      keys: { p256dh: 'p256dh-1', auth: 'auth-1' },
    });

    const fetchSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url, options) => {
      const path = typeof url === 'string' ? url : '';
      if (path === '/api/me') return mockMe;
      if (path === '/api/me/sessions') return mockSessions;
      if (path === '/api/public-config') return mockPublicConfig;
      if (path === '/api/notification-preferences') return mockPreferences;
      if (path === '/api/push/subscriptions' && options?.method === 'POST') {
        return {
          id: '33333333-3333-4333-8333-333333333333',
          endpoint: 'https://push.example.com/sub/1',
          createdAt: '2026-11-08T10:00:00Z',
        };
      }
      return { ok: true };
    });

    renderAccount();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /turn on on this device/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /turn on on this device/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/push/subscriptions',
        expect.objectContaining({
          method: 'POST',
          body: {
            endpoint: 'https://push.example.com/sub/1',
            keys: { p256dh: 'p256dh-1', auth: 'auth-1' },
          },
        }),
      );
      expect(screen.getByRole('button', { name: /turn off on this device/i })).toBeInTheDocument();
    });
  });
});
