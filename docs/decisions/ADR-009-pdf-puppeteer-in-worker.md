# ADR-009: PDFs rendered by Puppeteer in the worker from HTML templates

- **Status:** accepted (planning, 2026-11-07; built in task V9)
- **Deciders:** Rony (owner) with the planning agent

## Context

Receipts, statements and move-out settlements must be printable, look the same everywhere and handle layout such as tables and later Bangla text.

## Options considered

| Option                                                          | For                                     | Against                                                       |
| --------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| A PDF drawing library (PDFKit)                                  | Light                                   | Hand-placed coordinates; brittle tables and fonts             |
| Render inside the API                                           | No extra process                        | Chromium uses 50 to 150 MB per render and would block the API |
| **HTML templates rendered by Puppeteer in the worker** (chosen) | Normal HTML and CSS; the API stays fast | Chromium in the worker image; renders are asynchronous        |

## Decision

The API records what is needed (a receipt row with no file, or a `pdf.render` outbox row) and returns at once; the worker renders, saves through the storage driver and attaches the file. Until then the download endpoint answers `202 { status: 'rendering' }`.

## Consequences

- A voided payment gets a re-rendered receipt with a VOID watermark.
- Always close the browser in a `finally`.

## Where to see it

[PDF generation](/concepts/pdf-generation), [Receipts & statements](/features/receipts-and-statements), `apps/worker/src/pdf/`.
