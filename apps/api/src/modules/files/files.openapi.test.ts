import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Issue #44: the generated contract must describe the /api/files routes the web app relies on. */
const spec = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../../docs/reference/openapi.json', import.meta.url)), 'utf8'),
) as {
  paths: Record<
    string,
    Record<string, { requestBody?: { content: Record<string, unknown> }; responses: object }>
  >;
};

describe('OpenAPI: /api/files', () => {
  it('documents POST /api/files as multipart with its error statuses', () => {
    const op = spec.paths['/api/files']?.post;
    expect(op).toBeDefined();
    expect(Object.keys(op!.requestBody!.content)).toEqual(['multipart/form-data']);
    expect(Object.keys(op!.responses)).toEqual(expect.arrayContaining(['201', '413', '415', '429']));
  });

  it('documents GET /api/files/{id}/url with the variant query', () => {
    const op = spec.paths['/api/files/{id}/url']?.get as
      { parameters: Array<{ name: string; in: string }>; responses: object } | undefined;
    expect(op).toBeDefined();
    expect(op!.parameters.map((p) => `${p.in}:${p.name}`)).toEqual(
      expect.arrayContaining(['path:id', 'query:variant']),
    );
    expect(Object.keys(op!.responses)).toContain('200');
  });
});
