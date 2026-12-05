import { Emitter } from '@socket.io/redis-emitter';
import type { JobContext } from '../jobs/index.js';

/**
 * The part of `@socket.io/redis-emitter` the jobs use (tests pass a fake). Pass every target room in ONE `to`
 * call: Socket.io then delivers the event once per socket even when it sits in several of the rooms.
 */
export interface SocketEmitter {
  to(rooms: string | string[]): {
    emit(event: string, data: unknown): unknown;
  };
}

/** Error text safe to log or store: tokens, keys, URL credentials and bearer values redacted, max 500 chars. */
export function sanitizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = raw
    .replace(/(\b(?:token|key|secret|password|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(smtps?:\/\/)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
  return redacted.length > 500 ? `${redacted.slice(0, 497)}...` : redacted;
}

/**
 * A Socket.io Redis emitter whose publish never rejects: a Redis hiccup is logged and the job carries on,
 * because realtime events are best effort (the data is already committed; clients refetch on reconnect).
 */
export function createGuardedEmitter(ctx: Pick<JobContext, 'redis' | 'logger'>): SocketEmitter | null {
  if (!ctx.redis) return null;
  const guardedRedis = {
    publish: (ch: string, msg: string | Buffer) =>
      ctx.redis.publish(ch, msg).catch((err: unknown) => {
        ctx.logger.warn(
          { errName: err instanceof Error ? err.name : undefined, errMessage: sanitizeError(err) },
          'Socket emit publish failed',
        );
        return 0;
      }),
  };
  return new Emitter(guardedRedis) as unknown as SocketEmitter;
}
