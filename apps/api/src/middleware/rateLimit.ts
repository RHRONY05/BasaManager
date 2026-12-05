import type { Request, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { RedisStore, type RedisReply, type SendCommandFn } from 'rate-limit-redis';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@bm/shared/errors';
import { ApiError } from '../lib/ApiError';

export interface RateLimiters {
  loginLimiter: RequestHandler;
  forgotPasswordLimiter: RequestHandler;
  resendVerificationLimiter: RequestHandler;
  /** Strict per-IP limiter for token-consuming endpoints (signup, verify-email, reset-password, refresh). */
  authSensitiveLimiter: RequestHandler;
  /** Generous per-IP limiter for every other authenticated or session endpoint. */
  generalLimiter: RequestHandler;
  /** Per-user limiter for `POST /files` (mount after requireUser): caps how fast one account can fill storage. */
  uploadLimiter: RequestHandler;
}

/** Uploads allowed per user per window on `POST /files` (04-API.md, issue #37). */
export const UPLOAD_LIMIT = 30;
export const UPLOAD_WINDOW_MS = 10 * 60 * 1000;

export interface RateLimitOptions {
  authSensitiveLimit?: number;
  generalLimit?: number;
  uploadLimit?: number;
}

/**
 * Creates Redis-backed rate limiters for auth endpoints.
 */
export function createRateLimiters(redis: Redis, options: RateLimitOptions = {}): RateLimiters {
  const sendCommand = (async (...args: string[]) => {
    // ioredis accepts command name as first arg, followed by parameters
    const [command, ...rest] = args;
    return (await redis.call(command as string, ...rest)) as RedisReply;
  }) satisfies SendCommandFn;

  const loginLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    limit: 10, // 10 attempts per minute per IP
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand,
      prefix: 'rl:login:',
    }),
    handler: (_req, _res, next) => {
      next(new ApiError(ErrorCode.RATE_LIMITED, 'Too many login attempts. Please try again later.'));
    },
  });

  const forgotPasswordLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    limit: 10, // 10 attempts per minute per IP
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({
      sendCommand,
      prefix: 'rl:forgot:',
    }),
    handler: (_req, _res, next) => {
      next(new ApiError(ErrorCode.RATE_LIMITED, 'Too many requests. Please try again later.'));
    },
  });

  const resendVerificationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    limit: 3, // 3 attempts per hour
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    keyGenerator: (req: Request) => {
      const user = (req as Request & { user?: { id: string } }).user;
      return user ? user.id : req.ip || '127.0.0.1';
    },
    store: new RedisStore({
      sendCommand,
      prefix: 'rl:resend_verify:',
    }),
    handler: (_req, _res, next) => {
      next(
        new ApiError(
          ErrorCode.RATE_LIMITED,
          'Too many verification email requests. Please wait an hour before trying again.',
        ),
      );
    },
  });

  const authSensitiveLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: options.authSensitiveLimit ?? 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({ sendCommand, prefix: 'rl:auth_sensitive:' }),
    handler: (_req, _res, next) => {
      next(new ApiError(ErrorCode.RATE_LIMITED, 'Too many requests. Please try again later.'));
    },
  });

  const generalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: options.generalLimit ?? 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore({ sendCommand, prefix: 'rl:general:' }),
    handler: (_req, _res, next) => {
      next(new ApiError(ErrorCode.RATE_LIMITED, 'Too many requests. Please try again later.'));
    },
  });

  const uploadLimiter = rateLimit({
    windowMs: UPLOAD_WINDOW_MS,
    limit: options.uploadLimit ?? UPLOAD_LIMIT,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    keyGenerator: (req: Request) => req.user?.id ?? req.ip ?? '127.0.0.1',
    store: new RedisStore({ sendCommand, prefix: 'rl:upload:' }),
    handler: (_req, _res, next) => {
      next(new ApiError(ErrorCode.RATE_LIMITED, 'Too many uploads. Please try again in a few minutes.'));
    },
  });

  return {
    uploadLimiter,
    authSensitiveLimiter,
    generalLimiter,
    loginLimiter,
    forgotPasswordLimiter,
    resendVerificationLimiter,
  };
}
