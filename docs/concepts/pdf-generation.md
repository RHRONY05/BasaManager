# PDF generation

> **Written in task V9; updated in task V14 for statements.** Covers generating pixel-perfect rent receipts and financial statements using Puppeteer in the background worker, A4 print layout, conditional VOID watermarking, and secure signed downloads.

## What problem it solves

Tenants and landlords require official, legally verifiable documentation for transactions:

- **Rent receipts** for income tax declarations, employer house rent allowances, and proof of timely payment.
- **Monthly statements & annual summaries** for landlord tax audits and property accounting.

Generating PDFs presents several architectural challenges:

1. **CPU & Memory Overhead:** Headless Chrome instances (Puppeteer/Chromium) consume significant RAM (50–150 MB per render) and heavy CPU spikes. Running Chromium inside the main Express API process would block the single-threaded event loop, degrade API response latency, and risk Out-Of-Memory (OOM) crashes under concurrent user traffic.
2. **Layout Consistency:** Server-rendered PDFs using primitive canvas or raw text libraries (like PDFKit) often suffer from broken Bengali text rendering, inflexible tables, and brittle styling.
3. **Audit Trail & Immutability:** When a payment is voided, receipts must reflect this status clearly (e.g., prominent "VOID" watermark) without altering historical receipt sequences or numbers.

**Solution:** BasaManager renders PDFs using **Puppeteer in the background worker (`apps/worker`)** using standard HTML5/CSS print templates. The resulting PDF buffer is saved via the storage driver, linked to the `receipts` record, and served through expiring signed download URLs.

---

## How it works here

### 1. Separation of Concerns: Worker vs API

PDF generation is strictly asynchronous or backgrounded away from the main HTTP API request loop:

- When a payment is confirmed or directly recorded, the API assigns a sequential receipt number (e.g. `BM-2026-000001`) and creates the `receipts` record.
- The API never renders anything. A `receipts` row with `file_id = NULL` simply means "PDF not made yet".
- Every minute `renderReceiptsJob` (`apps/worker/src/jobs/renderReceipts.ts`, lock `lock:job:renderReceipts`) finds up to 20 receipts with `file_id IS NULL`, launches one Chromium and calls `PdfService.generateAndStoreReceiptPdf` (`apps/worker/src/pdf/pdf.service.ts`) for each. Receipts do not use the outbox: the empty `file_id` is the queue.
- Until the file exists, `GET /api/receipts/:id/download` answers `{ status: 'rendering' }` and the web app tries again.

### 2. A4 Print Template (`receipt.template.ts`)

The PDF layout is defined as clean, responsive HTML and CSS with print-specific media styles:

- **A4 page and margins**: the template has no `@page` rule. A4 and the 15 mm margins are set where the PDF is made, in `page.pdf({ format: 'A4', margin })` in `PdfService.renderHtmlToPdf` (`apps/worker/src/pdf/pdf.service.ts`).
- **Typography & Details**: Displays organisation header, landlord contact, receipt number, issue date, tenant details (name, phone, unit number), breakdown of allocated bills and line items, payment method, transaction reference, and total amount in BDT (৳).
- **Conditional VOID Watermark**: If `receipt.status === 'void'` (`isVoid` in `generateAndStoreReceiptPdf`), the template injects a semi-transparent red diagonal watermark spanning the center of the page (`.void-watermark` in `receipt.template.ts`: `transform: rotate(-30deg); font-size: 110px; font-weight: 900; letter-spacing: 12px; color: rgba(239, 68, 68, 0.18); border: 8px solid rgba(239, 68, 68, 0.25);`).

### 3. Puppeteer Headless Rendering

`PdfService.renderHtmlToPdf(html, browser?)` controls the headless Chrome lifecycle (it reuses a browser when the job passes one in, so a batch shares one Chromium):

```typescript
const browser = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
});
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  const pdfBuffer = await page.pdf({
    format: 'A4',
    printBackground: true,
    margin: { top: '15mm', right: '15mm', bottom: '15mm', left: '15mm' },
  });
  return Buffer.from(pdfBuffer);
} finally {
  await browser.close();
}
```

Key flags explained:

- `--no-sandbox` & `--disable-setuid-sandbox`: Required for running Chromium inside Linux container environments (Docker, Alpine, Ubuntu) without root escalation privileges.
- `--disable-dev-shm-usage`: Uses `/tmp` instead of `/dev/shm` to avoid shared memory crashes in memory-constrained Docker containers.
- `printBackground: true`: Ensures background colors, badge styling, and table borders are printed faithfully.

### 4. Storage & Retrieval Pipeline

1. The rendered PDF buffer is saved through the storage driver and a `files` row with `kind: 'receipt_pdf'` is added.
2. `receipts.file_id` is set only if it is still empty and the receipt is still valid (`updateMany`). If the payment was voided while the PDF was rendering, the update matches zero rows and the new file is soft-deleted instead of attached.
3. When a tenant or staff member clicks "Download Receipt", `GET /api/receipts/:id/download` (`PaymentsService.getReceiptDownloadUrl`) checks the role (landlord of the org, caretaker assigned to the building, tenant on the lease; anyone else gets `404 Receipt not found`) and returns a 5-minute signed URL.

### 5. Monthly & On-Demand Statements (V14)

Statement PDFs reuse `PdfService.renderHtmlToPdf(html, browser)` with two key differences from per-payment receipts:

1. **Up-front placeholder + `outbox` `pdf.render`:** Calling `POST /api/reports/statements` (`{ buildingId, month }` or `{ leaseId, from, to }`), or the 1st-of-month cron `monthlyStatementsJob` (`0 6 1 * *` Asia/Dhaka, queuing `statement.monthly` first with `dedupeKey` deduplication), inserts a `files` row (`kind: 'statement_pdf'`, `resourceType: 'raw'`, `sizeBytes: 0`, `sha256: ''`) together with a `pdf.render` outbox row in one transaction and immediately returns `202 { fileId }`.
2. **Batch Chromium reuse:** `renderStatementsJob` (`* * * * *`) launches **one** Puppeteer browser instance (`--no-sandbox`, `--disable-setuid-sandbox`, `--disable-dev-shm-usage`), renders up to `BATCH_SIZE = 10` claimed `statement_pdf` items through `renderBuildingStatementHtml` or `renderLeaseStatementHtml` (`apps/worker/src/pdf/statement.template.ts`, with `escapeHtml` sanitizing all org/building/tenant strings), uploads each PDF to private raw storage, updates `files.sizeBytes` and `sha256`, and closes the browser in `finally`.
3. **`202 { status: 'rendering' }` -> `200` URL + `file:ready`:** Until the worker sets `sizeBytes` and `sha256`, `GET /api/files/:id/url` returns HTTP `202 { data: { status: 'rendering' } }` (and rejects non-landlords with `404`). Meanwhile `renderStatementsJob` emits `file:ready` to `rooms.user(notifyUserId)` so `RealtimeProvider` invalidates `['fileUrl', fileId]` immediately alongside `useStatementFileUrl`'s 1000 ms poll.

---

## Diagram

```mermaid
flowchart TD
  subgraph API["Express API (apps/api)"]
    P["POST /payments/:id/confirm<br/>or POST /payments"] --> TX["db.$tx: Insert Receipt<br/>(Sequential receipt_counters)"]
    TX --> O["receipts row, file_id = NULL<br/>(no outbox row)"]
  end

  subgraph Worker["Background Worker (apps/worker)"]
    O -.->|renderReceiptsJob, every minute| W["PdfService.generateAndStoreReceiptPdf"]
    W --> TPL["Compile HTML Template<br/>(receipt.template.ts)"]
    TPL --> PUP["Launch Puppeteer Headless<br/>page.pdf({ format: 'A4' })"]
    PUP --> STR["Save via StorageDriver<br/>(Local or Cloudinary)"]
    STR --> DB["Insert files row (receipt_pdf)<br/>Set receipts.file_id"]
  end

  subgraph Client["Web Browser (apps/web)"]
    UI["Click 'Download Receipt'"] --> DL["GET /api/receipts/:id/download"]
    DL --> RLS["Verify Session & RLS"]
    RLS --> SIGN["Generate 5-min Signed URL"]
    SIGN --> BROWSER_DL["Browser Downloads PDF"]
  end

  classDef ours fill:#BFE3FD,stroke:none,color:#1f1f1f
  classDef worker fill:#FFF1B8,stroke:none,color:#1f1f1f
  classDef ok fill:#C9F2D6,stroke:none,color:#1f1f1f
  class P,TX,O,DL,RLS,SIGN ours
  class W,TPL,PUP,STR,DB worker
  class UI,BROWSER_DL ok
```

---

## Gotchas

- **Resource Leakage (Zombie Chromium Processes):** If an unhandled exception occurs before `browser.close()`, zombie Chrome processes remain in memory, consuming RAM and eventually causing server OOM. The browser launch and closure must **always** be wrapped in a `try ... finally` block.
- **Linux Docker Dependencies:** Headless Chromium requires underlying OS libraries (e.g. `libnss3`, `libatk-bridge2.0-0`, `libxss1`, `libasound2`). The application Dockerfile includes these standard dependencies for production deployment.
- **Font Availability:** If custom fonts fail to load or are blocked by network policies, Chromium falls back to system fonts, shifting text bounding boxes. Templates must specify standard web-safe fallback stacks (the receipt template uses `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`).
- **Voided Receipt Reproducibility:** When a payment is voided, `PaymentsService.voidPayment` soft-deletes the old PDF's `files` row, sets the receipt to `void` and clears `receipts.file_id`. The worker's `renderReceiptsJob` re-renders the receipt with a prominent diagonal VOID watermark. Because voiding deletes the original allocations and overpayment entries, the void receipt preserves payment header details with a VOID watermark, maintaining full financial auditability without serving an un-voided receipt.

---

## Where in code

- PDF Service & Templates:
  - `apps/worker/src/pdf/pdf.service.ts` — Puppeteer lifecycle, rendering, and storage upload
  - `apps/worker/src/pdf/receipt.template.ts` — HTML/CSS receipt layout and VOID watermark logic
  - `apps/worker/src/pdf/statement.template.ts` — HTML/CSS building monthly and lease ledger statement templates (`renderBuildingStatementHtml`, `renderLeaseStatementHtml`, `escapeHtml`)
- Worker statement jobs:
  - `apps/worker/src/jobs/renderReceipts.ts` — receipts with no file yet, 20 per minute
  - `apps/worker/src/pdf/settlement.template.ts` — the move-out settlement PDF (V15), queued as `pdf.render` with `kind: 'settlement'`
  - `apps/worker/src/jobs/renderStatements.ts` — Claims `pdf.render` (`statement_pdf` and `settlement_pdf`), renders with shared Chromium, updates `files`, emits `file:ready`
  - `apps/worker/src/jobs/monthlyStatements.ts` — Queues previous-month `statement.monthly` + `pdf.render` on the 1st (`0 6 1 * *` Asia/Dhaka)
- Storage configuration: `apps/api/src/config/storage/`
- Receipt & statement routes / controllers:
  - `apps/api/src/modules/payments/payments.routes.ts` (`GET /api/receipts/:id/download`)
  - `apps/api/src/modules/payments/payments.controller.ts` (`getReceiptDownload`)
  - `apps/api/src/modules/payments/payments.service.ts` (`getReceiptDownloadUrl`)
  - `apps/api/src/modules/reports/` (`POST /api/reports/statements`, `ReportsService.queueStatement`)
  - `apps/api/src/modules/files/` (`GET /api/files/:id/url`, `202 { status: 'rendering' }` -> `200` signed URL)
- Frontend receipt & statement integration:
  - `apps/web/src/pages/tenant/TenantBillDetailPage.tsx` (receipt download action)
  - `apps/web/src/pages/landlord/PaymentsPage.tsx` (receipt download button in history table)
  - `apps/web/src/pages/landlord/ReportsPage.tsx` & `apps/web/src/lib/api/reports.ts` (`useCreateStatement`, `useStatementFileUrl`)

---

## Self-check

1. Why is PDF generation delegated to the background worker rather than executed synchronously in the Express API request loop?
   <details><summary>Answer</summary>Headless Chromium instances require significant memory (50-150 MB) and CPU time. Running Puppeteer inside the single-threaded Node.js API process would block the event loop, degrade response times for all users, and risk OOM crashes under high traffic.</details>

2. How is a receipt visually identified as cancelled if the underlying payment was voided?
   <details><summary>Answer</summary>The HTML template checks <code>isVoid</code> (set when <code>receipt.status === 'void'</code>) and injects a prominent, rotated semi-transparent red "VOID" watermark across the center of the A4 page.</details>

3. What crucial safeguard prevents zombie Puppeteer processes from exhausting container memory during unexpected errors?
   <details><summary>Answer</summary>Every Puppeteer operation is wrapped in a <code>try ... finally</code> block ensuring that <code>await browser.close()</code> executes unconditionally, even if page navigation or PDF rendering throws an error.</details>

4. What happens if a payment is voided while its receipt PDF is still being rendered?
   <details><summary>Answer</summary>The worker's final <code>updateMany</code> only attaches the file when the receipt still has no <code>file_id</code> and is not void; otherwise it matches zero rows and the freshly made file is soft-deleted. The next minute's run renders the VOID version instead.</details>

5. Which Chrome flags are mandatory when running Puppeteer inside Linux container environments (Docker)?
   <details><summary>Answer</summary><code>--no-sandbox</code> and <code>--disable-setuid-sandbox</code> (to operate without root sandbox privileges) along with <code>--disable-dev-shm-usage</code> (to prevent crashes due to limited shared memory in <code>/dev/shm</code>).</details>

6. How does a tenant download their generated receipt from the browser?
   <details><summary>Answer</summary>The tenant hits <code>GET /receipts/:id/download</code>. The API checks the tenant's authentication and tenancy ownership, then retrieves an expiring signed URL from the storage driver (Local or Cloudinary) and redirects or returns the URL to the browser.</details>

7. Why does `GET /api/files/:id/url` return HTTP `202 { status: 'rendering' }` for a newly requested statement PDF instead of `404`?
   <details><summary>Answer</summary><code>ReportsService.queueStatement</code> and <code>monthlyStatementsJob</code> create the <code>files</code> row with <code>sizeBytes = 0</code> and <code>sha256 = ''</code> up front in the same transaction as the <code>pdf.render</code> outbox row. While those fields remain empty, <code>FilesService.getFileSignedUrl</code> tells the client it is still rendering; once <code>renderStatementsJob</code> finishes and updates <code>files</code>, the same route returns HTTP <code>200</code> with a signed download URL.</details>
