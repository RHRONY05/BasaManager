import type { LaunchOptions } from 'puppeteer';

/**
 * Chrome launch options for every PDF render (receipts, statements, settlements).
 *
 * Which Chrome runs: Puppeteer reads `PUPPETEER_EXECUTABLE_PATH` itself. The worker image sets it to the Debian
 * `/usr/bin/chromium` (and `PUPPETEER_SKIP_DOWNLOAD=1`); dev machines and CI download Chrome through Puppeteer and set nothing.
 *
 * Sandbox: Chrome's own sandbox needs unprivileged user namespaces, which Docker's default seccomp profile blocks, so in the
 * container it cannot start as the non-root `node` user. `--no-sandbox` is acceptable here ONLY because the browser never
 * opens a URL from outside: it renders HTML we build ourselves from escaped templates (`*.template.ts`) with no scripts and no
 * remote resources (remote loads are blocked by request interception and JavaScript is disabled in `PdfService`), then exits. Never point this browser at user-supplied URLs or unescaped user HTML.
 * `PDF_BROWSER_ARGS` (space separated) replaces the default flags, e.g. an empty-but-set value keeps the sandbox on.
 */
export const DEFAULT_PDF_BROWSER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-gpu',
];

export function pdfLaunchOptions(env: NodeJS.ProcessEnv = process.env): LaunchOptions {
  const raw = env['PDF_BROWSER_ARGS'];
  const args = raw === undefined ? DEFAULT_PDF_BROWSER_ARGS : raw.split(/\s+/).filter(Boolean);
  return { headless: true, args };
}
