import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distAssetsDir = path.resolve(__dirname, '../dist/assets');

if (!fs.existsSync(distAssetsDir)) {
  console.error(`Error: Directory not found: ${distAssetsDir}`);
  process.exit(1);
}

const files = fs.readdirSync(distAssetsDir);
const jsFiles = files.filter((f) => f.endsWith('.js'));

// Non-entry chunks budget: 100 KB gzip
const MAX_CHUNK_GZIP_BYTES = 100 * 1024;
const MAX_SENTRY_GZIP_BYTES = 200 * 1024;

// Fail loudly if the SDK ever lands in a chunk with another name (it would get the 100 KB route budget, or none).
const strayed = jsFiles.filter(
  (f) =>
    !f.startsWith('sentry-') && fs.readFileSync(path.join(distAssetsDir, f)).includes('sentry.javascript'),
);
if (strayed.length > 0) {
  console.error(
    `FAIL: the Sentry SDK is in ${strayed.join(', ')}; it must stay in the lazy \`sentry-*\` chunk.`,
  );
  process.exit(1);
}

const results = [];
let overLimitCount = 0;

for (const file of jsFiles) {
  const filePath = path.join(distAssetsDir, file);
  const content = fs.readFileSync(filePath);
  const gzipBytes = zlib.gzipSync(content).length;
  const gzipKb = (gzipBytes / 1024).toFixed(2);
  const isEntry = file.startsWith('index-');

  if (isEntry) {
    results.push({
      file,
      type: 'entry (size-limit)',
      gzipSize: `${gzipKb} KB`,
      limit: '200 KB',
      status: 'OK',
    });
  } else if (file.startsWith('sentry-')) {
    // The Sentry SDK is fetched on demand after first paint (lib/sentry.ts), never on a route's critical path:
    // it has its own, looser budget instead of the route-chunk one. vite.config.ts names the chunk `sentry`.
    const isOver = gzipBytes > MAX_SENTRY_GZIP_BYTES;
    if (isOver) overLimitCount++;
    results.push({
      file,
      type: 'deferred (Sentry SDK)',
      gzipSize: `${gzipKb} KB`,
      limit: '200 KB',
      status: isOver ? 'OVER LIMIT' : 'OK',
    });
  } else {
    const isOver = gzipBytes > MAX_CHUNK_GZIP_BYTES;
    if (isOver) {
      overLimitCount++;
    }
    results.push({
      file,
      type: 'route chunk',
      gzipSize: `${gzipKb} KB`,
      limit: '100 KB',
      status: isOver ? 'OVER LIMIT' : 'OK',
    });
  }
}

console.log('\n--- Route Chunk Bundle Budgets (max 100 KB gzip) ---');
console.table(results);

if (overLimitCount > 0) {
  console.error(`\nFAIL: ${overLimitCount} chunk(s) exceeded the 100 KB gzip budget.`);
  process.exit(1);
} else {
  console.log('\nPASS: All non-entry chunks are within the 100 KB gzip budget.');
}
