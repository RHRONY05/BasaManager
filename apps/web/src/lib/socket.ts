import type { Socket } from 'socket.io-client';

export interface NotificationNewPayload {
  id: string;
  type: string;
  title: string;
  link?: string | null;
}

export interface BillUpdatedPayload {
  billId: string;
  status: string;
}

export interface PaymentUpdatedPayload {
  paymentId: string;
  status: string;
}

export interface ServerToClientEvents {
  'notification:new': (payload: NotificationNewPayload) => void;
  'bill:updated': (payload: BillUpdatedPayload) => void;
  'payment:updated': (payload: PaymentUpdatedPayload) => void;
  'session:revoked': () => void;
}

export type AppSocket = Socket<ServerToClientEvents>;

/**
 * Dynamically imports socket.io-client so public routes (/ and /login) pay 0 bytes
 * for WebSocket/Socket.io in their initial bundle.
 */
export async function connectSocket(): Promise<AppSocket> {
  const { io } = await import('socket.io-client');
  return io({
    withCredentials: true,
    autoConnect: true,
  }) as AppSocket;
}
