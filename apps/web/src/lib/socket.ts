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

export interface NoticePostedPayload {
  noticeId: string;
}

export interface MaintenanceUpdatedPayload {
  requestId: string;
  status: string;
  eventId?: string;
}

export interface FileReadyPayload {
  fileId: string;
  kind: string;
}

export interface RoomSubscriptionPayload {
  type: 'request' | 'building';
  id: string;
}

export interface ServerToClientEvents {
  'notification:new': (payload: NotificationNewPayload) => void;
  'bill:updated': (payload: BillUpdatedPayload) => void;
  'payment:updated': (payload: PaymentUpdatedPayload) => void;
  'notice:posted': (payload: NoticePostedPayload) => void;
  'maintenance:updated': (payload: MaintenanceUpdatedPayload) => void;
  'file:ready': (payload: FileReadyPayload) => void;
  'session:revoked': () => void;
}

export interface RoomAck {
  ok: boolean;
  error?: string;
}

export interface ClientToServerEvents {
  'room:join': (payload: RoomSubscriptionPayload, ack?: (res: RoomAck) => void) => void;
  'room:leave': (payload: RoomSubscriptionPayload) => void;
}

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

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
