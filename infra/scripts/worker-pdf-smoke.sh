#!/usr/bin/env bash
# Proves a built worker image can render a PDF (the image once shipped without Chrome, so receipts never got a file).
#   infra/scripts/worker-pdf-smoke.sh <image>        e.g. bm-worker:ci   (run by the CI job "images (build + migrate)")
# Checks: runs as non-root, a Bengali font is installed, and PdfService.renderHtmlToPdf returns a real PDF containing text.
set -euo pipefail
IMAGE="${1:?usage: worker-pdf-smoke.sh <image>}"
test "$(docker run --rm --entrypoint id "$IMAGE" -un)" = node
docker run --rm --entrypoint fc-list "$IMAGE" :lang=bn family | grep -qi bengali
docker run --rm --cap-drop ALL --security-opt no-new-privileges --entrypoint node "$IMAGE" --import tsx -e '
const { PdfService } = await import("/app/src/pdf/pdf.service.ts");
const html = "<html><body><h1>Receipt BM-2026-000001</h1><p>\u09F3 1,500.00 \u09AC\u09BE\u09B8\u09BE</p></body></html>";
const pdf = await new PdfService().renderHtmlToPdf(html);
if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new Error("not a PDF");
if (pdf.length < 3000) throw new Error("PDF suspiciously small: " + pdf.length);
console.log("worker PDF smoke OK: " + pdf.length + " bytes");
'
