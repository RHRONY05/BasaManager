import { describe, expect, it } from 'vitest';
import { DEFAULT_PDF_BROWSER_ARGS, pdfLaunchOptions } from './launchOptions.js';

describe('pdfLaunchOptions', () => {
  it('keeps the default flags when PDF_BROWSER_ARGS is not set', () => {
    expect(pdfLaunchOptions({})).toEqual({ headless: true, args: DEFAULT_PDF_BROWSER_ARGS });
  });

  it('disables extensions and the GPU by default', () => {
    expect(DEFAULT_PDF_BROWSER_ARGS).toEqual(
      expect.arrayContaining(['--disable-extensions', '--disable-gpu']),
    );
  });

  it('replaces the flags from PDF_BROWSER_ARGS (empty value = sandbox on)', () => {
    expect(pdfLaunchOptions({ PDF_BROWSER_ARGS: '--disable-gpu  --foo' }).args).toEqual([
      '--disable-gpu',
      '--foo',
    ]);
    expect(pdfLaunchOptions({ PDF_BROWSER_ARGS: '' }).args).toEqual([]);
  });
});
