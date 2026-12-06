/**
 * The "now" shared validators use (e.g. "paidOn cannot be in the future"). Defaults to the wall clock; the API
 * points it at its injectable `clock` (`apps/api/src/lib/clock.ts`) so CLOCK_OVERRIDE and test clocks apply to
 * request validation too, not only to services.
 */
let nowProvider: () => Date = () => new Date();

export function setSharedNow(provider: () => Date): void {
  nowProvider = provider;
}

export function sharedNow(): Date {
  return nowProvider();
}
