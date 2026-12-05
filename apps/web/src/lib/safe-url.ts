/**
 * Returns the URL only when it is a `blob:` object URL (made by URL.createObjectURL),
 * otherwise an empty string. Used at `<img src>` sinks so a non-blob value can never
 * reach the DOM (CodeQL js/xss-through-dom).
 */
export function safeBlobUrl(url: string | null | undefined): string {
  if (typeof url !== 'string') return '';
  return /^blob:/i.test(url) ? url : '';
}
