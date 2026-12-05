/** Today's calendar date (YYYY-MM-DD) in Asia/Dhaka, the app's one timezone. */
export function todayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
}
