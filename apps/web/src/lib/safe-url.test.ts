import { describe, expect, it } from 'vitest';
import { safeBlobUrl } from './safe-url';

describe('safeBlobUrl', () => {
  it('keeps blob: URLs', () => {
    expect(safeBlobUrl('blob:http://localhost/abc-123')).toBe('blob:http://localhost/abc-123');
  });

  it('rejects javascript:, data:, http(s) and relative URLs', () => {
    expect(safeBlobUrl('javascript:alert(1)')).toBe('');
    expect(safeBlobUrl('data:text/html,<script>1</script>')).toBe('');
    expect(safeBlobUrl('https://evil.example/x.png')).toBe('');
    expect(safeBlobUrl('/x.png')).toBe('');
  });

  it('returns empty string for null, undefined and empty input', () => {
    expect(safeBlobUrl(null)).toBe('');
    expect(safeBlobUrl(undefined)).toBe('');
    expect(safeBlobUrl('')).toBe('');
  });
});
