import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth/AuthContext';
import { runSingleFlightRefresh } from '../lib/api/client';
import { buildingsQueryOptions } from '../lib/api/buildings';
import { keys } from '../lib/api/keys';
import {
  connectSocket,
  type AppSocket,
  type MaintenanceUpdatedPayload,
  type RoomSubscriptionPayload,
} from '../lib/socket';

const BASE_AUTH_RECONNECT_DELAY_MS = 1000;
const MAX_AUTH_RECONNECT_DELAY_MS = 30_000;

export interface MaintenanceUpdateEvent extends MaintenanceUpdatedPayload {
  receivedAt: number;
}

interface RealtimeContextValue {
  subscribeRoom: (room: RoomSubscriptionPayload) => () => void;
  lastMaintenanceUpdate: MaintenanceUpdateEvent | null;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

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

function roomKey(room: RoomSubscriptionPayload): string {
  return `${room.type}:${room.id}`;
}

export interface RealtimeProviderProps {
  children: ReactNode;
}

/**
 * Emits `room:join` and reads the ack: a transient 'Failed to join room' is retried once, anything else
 * (e.g. 'Forbidden') marks the room denied so reconnects stop asking, with a single console warning.
 */
function requestRoomJoin(
  socket: AppSocket,
  room: RoomSubscriptionPayload,
  denied: Set<string>,
  retried: Set<string>,
): void {
  const key = roomKey(room);
  if (denied.has(key)) return;
  socket.emit('room:join', room, (res) => {
    if (res?.ok) {
      retried.delete(key);
      return;
    }
    if (res?.error === 'Failed to join room' && !retried.has(key)) {
      retried.add(key);
      requestRoomJoin(socket, room, denied, retried);
      return;
    }
    denied.add(key);
    // eslint-disable-next-line no-console -- a refused room is otherwise invisible; logged once per room
    console.warn(`[realtime] could not join room ${key}: ${res?.error ?? 'unknown error'}`);
  });
}

export function RealtimeProvider({ children }: RealtimeProviderProps) {
  const { t } = useTranslation();
  const { status, activeOrg, role, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [reconnecting, setReconnecting] = useState(false);
  const [lastMaintenanceUpdate, setLastMaintenanceUpdate] = useState<MaintenanceUpdateEvent | null>(null);
  const hasConnectedRef = useRef(false);
  const signOutRef = useRef(signOut);
  const socketRef = useRef<AppSocket | null>(null);
  const roomCountsRef = useRef<Map<string, { room: RoomSubscriptionPayload; count: number }>>(new Map());
  const roleRef = useRef(role);

  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    signOutRef.current = signOut;
  }, [signOut]);

  // Rooms the server refused (stop retrying them) and rooms already retried once after a transient failure.
  const deniedRoomsRef = useRef<Set<string>>(new Set());
  const retriedRoomsRef = useRef<Set<string>>(new Set());

  const joinRoom = useCallback((socket: AppSocket, room: RoomSubscriptionPayload) => {
    requestRoomJoin(socket, room, deniedRoomsRef.current, retriedRoomsRef.current);
  }, []);

  const subscribeRoom = useCallback(
    (room: RoomSubscriptionPayload) => {
      const key = roomKey(room);
      const existing = roomCountsRef.current.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        roomCountsRef.current.set(key, { room, count: 1 });
        if (socketRef.current?.connected) {
          joinRoom(socketRef.current, room);
        }
      }

      return () => {
        const current = roomCountsRef.current.get(key);
        if (!current) return;
        current.count -= 1;
        if (current.count <= 0) {
          roomCountsRef.current.delete(key);
          deniedRoomsRef.current.delete(key);
          retriedRoomsRef.current.delete(key);
          if (socketRef.current?.connected) {
            socketRef.current.emit('room:leave', current.room);
          }
        }
      };
    },
    [joinRoom],
  );

  useEffect(() => {
    if (status !== 'signedIn') {
      hasConnectedRef.current = false;
      socketRef.current = null;
      return;
    }

    let cancelled = false;
    let stopped = false;
    let refreshInFlight = false;
    let authRetryAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    let activeSocket: AppSocket | null = null;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const clearHighlightTimer = () => {
      if (highlightTimer !== null) {
        clearTimeout(highlightTimer);
        highlightTimer = null;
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

        socket.on('connect', () => {
          hasConnectedRef.current = true;
          authRetryAttempt = 0;
          clearReconnectTimer();
          setReconnecting(false);
          for (const entry of roomCountsRef.current.values()) {
            joinRoom(socket, entry.room);
          }
        });

        socket.on('disconnect', () => {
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
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        });

        socket.on('payment:updated', () => {
          void queryClient.invalidateQueries({ queryKey: ['payments'] });
          void queryClient.invalidateQueries({ queryKey: ['bills'] });
          void queryClient.invalidateQueries({ queryKey: keys.dues() });
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        });

        socket.on('notice:posted', () => {
          void queryClient.invalidateQueries({ queryKey: ['notices'] });
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
        });

        socket.on('file:ready', (payload) => {
          if (payload?.fileId) {
            void queryClient.invalidateQueries({ queryKey: ['fileUrl', payload.fileId] });
          } else {
            void queryClient.invalidateQueries({ queryKey: ['fileUrl'] });
          }
        });

        socket.on('maintenance:updated', (payload) => {
          // Tenants sit in building rooms (for notices) but only follow maintenance through the
          // request rooms they opened, so a building-room broadcast about someone else's request is ignored.
          if (roleRef.current === 'tenant' && !roomCountsRef.current.has(`request:${payload?.requestId}`)) {
            return;
          }
          void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
          if (payload?.requestId) {
            void queryClient.invalidateQueries({ queryKey: keys.maintenanceRequest(payload.requestId) });
            setLastMaintenanceUpdate({
              requestId: payload.requestId,
              status: payload.status,
              eventId: payload.eventId,
              receivedAt: Date.now(),
            });
            clearHighlightTimer();
            highlightTimer = setTimeout(() => {
              highlightTimer = null;
              setLastMaintenanceUpdate(null);
            }, 2500);
          }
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
      clearReconnectTimer();
      clearHighlightTimer();
      setReconnecting(false);
      if (socketRef.current === activeSocket) {
        socketRef.current = null;
      }
      if (activeSocket) {
        activeSocket.disconnect();
        activeSocket = null;
      }
    };
  }, [status, queryClient, joinRoom]);

  const orgId = activeOrg?.orgId ?? null;
  const { data: buildings } = useQuery({
    ...buildingsQueryOptions(orgId),
    enabled:
      status === 'signedIn' && Boolean(orgId) && role !== 'admin' && activeOrg?.orgStatus !== 'suspended',
  });

  const buildingIds = useMemo(
    () =>
      (buildings ?? [])
        .map((b) => b.id)
        .sort()
        .join(','),
    [buildings],
  );

  // Every non-admin member listens on the building rooms they may join (notice:posted).
  useEffect(() => {
    if (status !== 'signedIn' || !buildingIds) return;
    const unsubs = buildingIds.split(',').map((id) => subscribeRoom({ type: 'building', id }));
    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [status, buildingIds, subscribeRoom]);

  const contextValue = useMemo(
    () => ({ subscribeRoom, lastMaintenanceUpdate }),
    [subscribeRoom, lastMaintenanceUpdate],
  );

  return (
    <RealtimeContext.Provider value={contextValue}>
      {children}
      {status === 'signedIn' && reconnecting && (
        <div className="fixed bottom-20 md:bottom-4 right-4 z-50 pointer-events-none" data-layout-ignore>
          <span className="pill-live" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>{t('realtime.reconnecting')}</span>
          </span>
        </div>
      )}
    </RealtimeContext.Provider>
  );
}

/**
 * Joins a single Socket.io room (`request:<id>` or `building:<id>`) while mounted and leaves on unmount.
 * Safe no-op when rendered outside RealtimeProvider (e.g., unit tests).
 */
export function useRealtimeRoom(type: 'request' | 'building', id: string | null | undefined): void {
  const ctx = useContext(RealtimeContext);
  const subscribeRoom = ctx?.subscribeRoom;

  useEffect(() => {
    if (!subscribeRoom || !id) return;
    return subscribeRoom({ type, id });
  }, [subscribeRoom, type, id]);
}

/**
 * Joins multiple Socket.io rooms while mounted and leaves on unmount or when the list changes.
 */
export function useRealtimeRooms(rooms: readonly RoomSubscriptionPayload[]): void {
  const ctx = useContext(RealtimeContext);
  const subscribeRoom = ctx?.subscribeRoom;
  const serialized = rooms
    .map((r) => `${r.type}:${r.id}`)
    .sort()
    .join(',');

  useEffect(() => {
    if (!subscribeRoom || !serialized) return;
    const unsubs = serialized.split(',').map((entry) => {
      const [type, id] = entry.split(':') as ['request' | 'building', string];
      return subscribeRoom({ type, id });
    });
    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [subscribeRoom, serialized]);
}

export function useLastMaintenanceUpdate(): MaintenanceUpdateEvent | null {
  const ctx = useContext(RealtimeContext);
  return ctx?.lastMaintenanceUpdate ?? null;
}
