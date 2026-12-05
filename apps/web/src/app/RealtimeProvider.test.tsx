import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RealtimeProvider } from './RealtimeProvider';
import * as AuthModule from './auth/AuthContext';
import * as ClientModule from '../lib/api/client';
import * as SocketModule from '../lib/socket';

function makeMockSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    connected: false,
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    }),
    emit: vi.fn((_event: string, _payload: unknown, ack?: (res: { ok: boolean }) => void) => {
      ack?.({ ok: true });
    }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    emitEvent(event: string, ...args: unknown[]) {
      if (event === 'connect') this.connected = true;
      if (event === 'disconnect') this.connected = false;
      for (const cb of listeners.get(event) ?? []) {
        cb(...args);
      }
    },
  };
}

describe('RealtimeProvider socket auth reconnect', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u-1',
        email: 'user@example.com',
        fullName: 'User',
        phone: null,
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [],
      activeOrg: null,
      role: 'tenant',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes auth cookies and reconnects with exponential backoff on auth connect_error', async () => {
    const mockSocket = makeMockSocket();
    vi.spyOn(SocketModule, 'connectSocket').mockResolvedValue(mockSocket as never);
    const refreshSpy = vi.spyOn(ClientModule, 'runSingleFlightRefresh').mockResolvedValue(undefined);

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider>
          <div>child</div>
        </RealtimeProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockSocket.on).toHaveBeenCalled();

    // 1st auth failure -> refreshes, waits 1s backoff, then calls socket.connect()
    await act(async () => {
      mockSocket.emitEvent('connect_error', new Error('Invalid or expired authentication token'));
      await Promise.resolve();
    });

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(refreshSpy).toHaveBeenCalledWith('/socket.io');
    expect(mockSocket.connect).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(mockSocket.connect).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mockSocket.connect).toHaveBeenCalledTimes(1);

    // 2nd auth failure without successful connect -> waits 2s backoff before reconnect
    await act(async () => {
      mockSocket.emitEvent('connect_error', new Error('Authentication cookie missing'));
      await Promise.resolve();
    });
    expect(refreshSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(mockSocket.connect).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mockSocket.connect).toHaveBeenCalledTimes(2);
  });

  it('stops retrying when single-flight refresh fails (signed out) and ignores non-auth errors', async () => {
    const mockSocket = makeMockSocket();
    vi.spyOn(SocketModule, 'connectSocket').mockResolvedValue(mockSocket as never);
    const refreshSpy = vi
      .spyOn(ClientModule, 'runSingleFlightRefresh')
      .mockRejectedValue(new Error('SESSION_REVOKED'));

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider>
          <div>child</div>
        </RealtimeProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Transport error should not invoke token refresh
    await act(async () => {
      mockSocket.emitEvent('connect_error', new Error('websocket error'));
      await Promise.resolve();
    });
    expect(refreshSpy).not.toHaveBeenCalled();

    // Auth error with failing refresh stops future auth reconnect loops
    await act(async () => {
      mockSocket.emitEvent('connect_error', new Error('Session revoked'));
      await Promise.resolve();
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mockSocket.connect).not.toHaveBeenCalled();

    await act(async () => {
      mockSocket.emitEvent('connect_error', new Error('Invalid or expired authentication token'));
      await Promise.resolve();
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('joins building rooms on connect and invalidates notices on notice:posted', async () => {
    const mockSocket = makeMockSocket();
    vi.spyOn(SocketModule, 'connectSocket').mockResolvedValue(mockSocket as never);
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u-1',
        email: 'tenant@example.com',
        fullName: 'Tenant',
        phone: null,
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [],
      activeOrg: {
        membershipId: 'm-1',
        orgId: 'org-1',
        orgName: 'Org 1',
        role: 'tenant',
        status: 'active',
        orgStatus: 'active',
      },
      role: 'tenant',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn().mockResolvedValue(undefined),
    });
    const apiSpy = vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) => {
      if (url === '/api/buildings') {
        return [{ id: 'bld-1', name: 'Shanti Neer' }];
      }
      return [];
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider>
          <div>child</div>
        </RealtimeProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      mockSocket.emitEvent('connect');
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(apiSpy).toHaveBeenCalledWith('/api/buildings', {
      headers: { 'X-Org-Id': 'org-1' },
    });
    expect(mockSocket.emit).toHaveBeenCalledWith(
      'room:join',
      { type: 'building', id: 'bld-1' },
      expect.any(Function),
    );

    await act(async () => {
      mockSocket.emitEvent('notice:posted', { noticeId: 'n-1' });
      await Promise.resolve();
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['notices'] });

    // Tenants sit in building rooms for notices, so a maintenance broadcast for a request they did not open is ignored.
    invalidateSpy.mockClear();
    await act(async () => {
      mockSocket.emitEvent('maintenance:updated', { requestId: 'req-of-a-neighbour', status: 'resolved' });
      await Promise.resolve();
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['maintenance'] });
  });

  it('stops retrying a room the server denied and retries a transient failure once (#40)', async () => {
    const mockSocket = makeMockSocket();
    const results = new Map<string, Array<{ ok: boolean; error?: string }>>();
    results.set('bld-denied', [{ ok: false, error: 'Forbidden' }]);
    results.set('bld-flaky', [
      { ok: false, error: 'Failed to join room' },
      { ok: false, error: 'Failed to join room' },
    ]);
    mockSocket.emit = vi.fn(
      (_event: string, payload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const id = (payload as { id: string }).id;
        ack?.(results.get(id)?.shift() ?? { ok: false, error: 'Forbidden' });
      },
    );
    vi.spyOn(SocketModule, 'connectSocket').mockResolvedValue(mockSocket as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(AuthModule, 'useAuth').mockReturnValue({
      status: 'signedIn',
      user: {
        id: 'u-1',
        email: 't@example.com',
        fullName: 'T',
        phone: null,
        emailVerified: true,
        isPlatformAdmin: false,
      },
      memberships: [],
      activeOrg: {
        membershipId: 'm-1',
        orgId: 'org-1',
        orgName: 'Org 1',
        role: 'tenant',
        status: 'active',
        orgStatus: 'active',
      },
      role: 'tenant',
      switchOrg: vi.fn(),
      switchToAdmin: vi.fn(),
      signOut: vi.fn().mockResolvedValue(undefined),
    });
    vi.spyOn(ClientModule, 'apiFetch').mockImplementation(async (url) =>
      url === '/api/buildings'
        ? [
            { id: 'bld-denied', name: 'A' },
            { id: 'bld-flaky', name: 'B' },
          ]
        : [],
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider>
          <div>child</div>
        </RealtimeProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      mockSocket.emitEvent('connect');
      await vi.advanceTimersByTimeAsync(10);
    });

    const joinsFor = (id: string) =>
      mockSocket.emit.mock.calls.filter((c) => c[0] === 'room:join' && (c[1] as { id: string }).id === id)
        .length;
    // Denied: one attempt. Flaky: first attempt plus exactly one retry.
    expect(joinsFor('bld-denied')).toBe(1);
    expect(joinsFor('bld-flaky')).toBe(2);
    expect(warn).toHaveBeenCalledTimes(2);

    // A reconnect re-joins nothing that was refused.
    await act(async () => {
      mockSocket.emitEvent('disconnect');
      mockSocket.emitEvent('connect');
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(joinsFor('bld-denied')).toBe(1);
    expect(joinsFor('bld-flaky')).toBe(2);
  });
});
