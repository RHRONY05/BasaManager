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
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    emitEvent(event: string, ...args: unknown[]) {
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
      },
      memberships: [],
      activeOrg: null,
      role: 'tenant',
      switchOrg: vi.fn(),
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
});
