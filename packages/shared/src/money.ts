/**
 * Formats integer poisha (100 poisha = 1 Taka) into a Bangladeshi Taka string.
 * Uses en-IN grouping (e.g. ৳12,500, ৳1,25,000, ৳1,25,00,000).
 * Displays whole taka unless there is a non-zero poisha remainder (then 2 decimals).
 * Negative values use U+2212 minus sign: −৳12,500.
 */
export function formatMoney(poisha: number | bigint, options?: { forceDecimals?: boolean }): string {
  const isNegative = poisha < 0;
  const absVal = typeof poisha === 'bigint' ? (poisha < 0n ? -poisha : poisha) : Math.abs(poisha);

  const poishaRemainder = typeof absVal === 'bigint' ? absVal % 100n : Math.round(absVal % 100);

  const hasDecimals = options?.forceDecimals || poishaRemainder > 0;
  const takaAmount =
    typeof absVal === 'bigint' ? (hasDecimals ? Number(absVal) / 100 : absVal / 100n) : absVal / 100;

  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  }).format(takaAmount);

  const sign = isNegative ? '\u2212' : '';
  return `${sign}৳${formatted}`;
}
