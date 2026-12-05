import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Building } from '@bm/shared/api/buildings';
import { useAuth } from './auth/AuthContext';
import { apiFetch, runSingleFlightRefresh } from '../lib/api/client';
import { keys } from '../lib/api/keys';
import { connectSocket, type AppSocket } from '../lib/socket';

const BASE_AUTH_RECONNECT_DELAY_MS = 1000;
const MAX_AUTH_RECONNECT_DELAY_MS = 30_000;

function isSocketAuthError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String(err.message)
        : String(err ?? '');
  return (
    message.includes('Authentication cookie missing') ||
    message.includes('Invalid or expired authentication token') ||
    message.includes('Session revoked')
  );
}

export interface RealtimeProviderProps {
  children: ReactNode;
}

export function RealtimeProvider({ children }: RealtimeProviderProps) {
  const { t } = useTranslation();
  const { status, activeOrg, role, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [reconnecting, setReconnecting] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const hasConnectedRef = useRef(false);
  const signOutRef = useRef(signOut);
  const socketRef = useRef<AppSocket | null>(null);
  const joinedBuildingsRef = useRef<Set<string>>(new Set());

  const orgId = activeOrg?.orgId ?? null;
  const { data: buildings } = useQuery({
    queryKey: keys.buildings(),
    queryFn: () =>
      apiFetch<Building[]>('/api/buildings', {
        headers: orgId ? { 'X-Org-Id': orgId } : undefined,
      }),
    enabled: status === 'signedIn' && Boolean(orgId) && role !== 'admin',
  });

  useEffect(() => {
    signOutRef.current = signOut;
  }, [signOut]);

  useEffect(() => {
    if (status !== 'signedIn') {
      hasConnectedRef.current = false;
      joinedBuildingsRef.current.clear();
      return;
    }

    let cancelled = false;
    let stopped = false;
    let refreshInFlight = false;
    let authRetryAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let activeSocket: AppSocket | null = null;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    void connectSocket()
      .then((socket) => {
        if (cancelled) {
          socket.disconnect();
          return;
        }
        activeSocket = socket;
        socketRef.current = socket;

        const handleConnect = () => {
          hasConnectedRef.current = true;
          authRetryAttempt = 0;
          clearReconnectTimer();
          joinedBuildingsRef.current.clear();
          setReconnecting(false);
          setIsConnected(true);
        };

        socket.on('connect', handleConnect);
        if (socket.connected) {
          handleConnect();
        }

        socket.on('disconnect', () => {
          joinedBuildingsRef.current.clear();
          setIsConnected(false);
          if (hasConnectedRef.current && !stopped) {
            setReconnecting(true);
          }
        });

        socket.on('connect_error', (err) => {
          if (cancelled || stopped) return;
          if (hasConnectedRef.current) {
            setReconnecting(true);
          }

          if (!isSocketAuthError(err)) {
            return;
          }

          if (refreshInFlight || reconnectTimer !== null) {
            return;
          }

          refreshInFlight = true;
          void runSingleFlightRefresh('/socket.io')
            .then(() => {
              if (cancelled || stopped) return;
              const delayMs = Math.min(
                MAX_AUTH_RECONNECT_DELAY_MS,
                BASE_AUTH_RECONNECT_DELAY_MS * 2 ** authRetryAttempt,
              );
              authRetryAttempt += 1;
              clearReconnectTimer();
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                if (!cancelled && !stopped) {
                  socket.connect();
                }
              }, delayMs);
            })
            .catch(() => {
              stopped = true;
              clearReconnectTimer();
              setReconnecting(false);
            })
            .finally(() => {
              refreshInFlight = false;
            });
        });

        socket.on('notification:new', (payload) => {
          void queryClient.invalidateQueries({ queryKey: keys.notifications() });
          void queryClient.invalidateQueries({ queryKey: keys.unreadNotificationCount() });
          if (payload?.type === 'notice.posted') {
            void queryClient.invalidateQueries({ queryKey: ['notices'] });
          }
        });

        socket.on('bill:updated', () => {
          void queryClient.invalidateQueries({ queryKey: ['bills'] });
          void queryClient.invalidateQueries({ queryKey: keys.dues() });
        });

        socket.on('payment:updated', () => {
          void queryClient.invalidateQueries({ queryKey: ['payments'] });
          void queryClient.invalidateQueries({ queryKey: ['bills'] });
          void queryClient.invalidateQueries({ queryKey: keys.dues() });
        });

        socket.on('notice:posted', () => {
          void queryClient.invalidateQueries({ queryKey: ['notices'] });
        });

        socket.on('session:revoked', () => {
          void signOutRef.current();
        });
      })
      .catch(() => {
        // Connection errors are handled by reconnect logic when signed in
      });

    return () => {
      cancelled = true;
      stopped = true;
      hasConnectedRef.current = false;
      setIsConnected(false);
      joinedBuildingsRef.current.clear();
      clearReconnectTimer();
      setReconnecting(false);
      if (socketRef.current === activeSocket) {
        socketRef.current = null;
      }
      if (activeSocket) {
        activeSocket.disconnect();
        activeSocket = null;
      }
    };
  }, [status, queryClient]);

  useEffect(() => {
    const socket = socketRef.current;
    if (
      status !== 'signedIn' ||
      !isConnected ||
      !socket ||
      typeof socket.emit !== 'function' ||
      !buildings?.length
    ) {
      return;
    }

    for (const building of buildings) {
      if (joinedBuildingsRef.current.has(building.id)) {
        continue;
      }
      joinedBuildingsRef.current.add(building.id);
      socket.emit('room:join', { type: 'building', id: building.id }, (ack) => {
        if (ack && !ack.ok) {
          joinedBuildingsRef.current.delete(building.id);
        }
      });
    }
  }, [status, isConnected, buildings, activeOrg?.orgId]);

  return (
    <>
      {children}
      {status === 'signedIn' && reconnecting && (
        <div className="fixed bottom-20 md:bottom-4 right-4 z-50 pointer-events-none" data-layout-ignore>
          <span className="pill-live" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>{t('realtime.reconnecting')}</span>
          </span>
        </div>
      )}
    </>
  );
}
