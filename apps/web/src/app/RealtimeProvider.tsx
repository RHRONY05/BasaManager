import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth/AuthContext';
import { keys } from '../lib/api/keys';
import { connectSocket, type AppSocket } from '../lib/socket';

export interface RealtimeProviderProps {
  children: ReactNode;
}

export function RealtimeProvider({ children }: RealtimeProviderProps) {
  const { t } = useTranslation();
  const { status, signOut } = useAuth();
  const queryClient = useQueryClient();
  const [reconnecting, setReconnecting] = useState(false);
  const hasConnectedRef = useRef(false);
  const signOutRef = useRef(signOut);

  useEffect(() => {
    signOutRef.current = signOut;
  }, [signOut]);

  useEffect(() => {
    if (status !== 'signedIn') {
      hasConnectedRef.current = false;
      return;
    }

    let cancelled = false;
    let activeSocket: AppSocket | null = null;

    void connectSocket()
      .then((socket) => {
        if (cancelled) {
          socket.disconnect();
          return;
        }
        activeSocket = socket;

        socket.on('connect', () => {
          hasConnectedRef.current = true;
          setReconnecting(false);
        });

        socket.on('disconnect', () => {
          if (hasConnectedRef.current) {
            setReconnecting(true);
          }
        });

        socket.on('connect_error', () => {
          if (hasConnectedRef.current) {
            setReconnecting(true);
          }
        });

        socket.on('notification:new', () => {
          void queryClient.invalidateQueries({ queryKey: keys.notifications() });
          void queryClient.invalidateQueries({ queryKey: keys.unreadNotificationCount() });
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

        socket.on('session:revoked', () => {
          void signOutRef.current();
        });
      })
      .catch(() => {
        // Connection errors are handled by reconnect logic when signed in
      });

    return () => {
      cancelled = true;
      hasConnectedRef.current = false;
      setReconnecting(false);
      if (activeSocket) {
        activeSocket.disconnect();
        activeSocket = null;
      }
    };
  }, [status, queryClient]);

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
