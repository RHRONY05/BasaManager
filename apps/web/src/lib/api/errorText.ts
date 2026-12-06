import { ApiRequestError } from './client';

/** The most specific message an API error carries: the first field detail, else the error's own message. */
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiRequestError) {
    return err.details?.[0]?.message ?? err.message ?? fallback;
  }
  return err instanceof Error ? err.message : fallback;
}
