import puppeteer from 'puppeteer';
import { describe, it, expect, vi } from 'vitest';
import { pdfLaunchOptions } from './launchOptions.js';
import { renderReceiptHtml, formatTaka } from './receipt.template.js';
import { PdfService } from './pdf.service.js';

describe('Receipt Template & PDF Service', () => {
  it('formats poisha to taka without float inaccuracy', () => {
    expect(formatTaka(1500000)).toBe('৳15,000.00');
    expect(formatTaka(50)).toBe('৳0.50');
    expect(formatTaka(0)).toBe('৳0.00');
    expect(formatTaka(-250000)).toBe('-৳2,500.00');
  });

  it('renders valid receipt HTML with tenant, building, unit and allocations', () => {
    const html = renderReceiptHtml({
      receiptNumber: 'BM-2026-000001',
      isVoid: false,
      orgName: 'Green View Properties',
      buildingName: 'Green Tower',
      unitNumber: '4A',
      tenantName: 'John Doe',
      tenantEmail: 'john@example.com',
      amountPoisha: 2000000,
      method: 'bkash',
      reference: 'BKASH-TRX-123',
      paidOn: '2026-11-11',
      issuedAt: '2026-11-11',
      allocations: [
        {
          periodMonth: '2026-11-01',
          amountPoisha: 2000000,
        },
      ],
    });

    expect(html).toContain('BM-2026-000001');
    expect(html).toContain('Green View Properties');
    expect(html).toContain('Green Tower');
    expect(html).toContain('4A');
    expect(html).toContain('John Doe');
    expect(html).toContain('BKASH-TRX-123');
    expect(html).toContain('৳20,000.00');
    expect(html).not.toContain('class="void-watermark"');
  });

  it('renders VOID watermark when isVoid is true', () => {
    const html = renderReceiptHtml({
      receiptNumber: 'BM-2026-000001',
      isVoid: true,
      orgName: 'Green View Properties',
      buildingName: 'Green Tower',
      unitNumber: '4A',
      tenantName: 'John Doe',
      amountPoisha: 2000000,
      method: 'cash',
      paidOn: '2026-11-11',
      issuedAt: '2026-11-11',
      allocations: [],
    });

    expect(html).toContain('class="void-watermark"');
    expect(html).toContain('VOID');
  });

  it('renders HTML to valid PDF Buffer using headless Chrome', async () => {
    const service = new PdfService();
    const html = '<html><body><h1>BasaManager Test Receipt</h1></body></html>';
    const pdfBuf = await service.renderHtmlToPdf(html);

    expect(pdfBuf).toBeInstanceOf(Buffer);
    expect(pdfBuf.length).toBeGreaterThan(100);
    // PDF magic bytes %PDF
    expect(pdfBuf.toString('ascii', 0, 4)).toBe('%PDF');
  }, 20000);

  it('renders but never loads remote resources, and does not run scripts', async () => {
    const browser = await puppeteer.launch(pdfLaunchOptions());
    const failed: string[] = [];
    const finished: string[] = [];
    const realNewPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
      const page = await realNewPage();
      page.on('requestfailed', (r) => failed.push(r.url()));
      page.on('requestfinished', (r) => finished.push(r.url()));
      return page;
    };
    try {
      const html =
        '<html><body><h1 id="t">Receipt</h1><img src="http://127.0.0.1:1/x">' +
        '<script>document.getElementById("t").textContent="SCRIPT RAN"</script></body></html>';
      const pdf = await new PdfService().renderHtmlToPdf(html, browser);
      expect(pdf.toString('ascii', 0, 4)).toBe('%PDF');
      expect(failed).toContain('http://127.0.0.1:1/x');
      expect(finished.filter((u) => !u.startsWith('data:') && !u.startsWith('about:'))).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30000);

  it('aborts attaching and soft deletes generated file if receipt status changes during render', async () => {
    const service = new PdfService();
    let softDeletedFileId: string | null = null;

    const receipt = {
      id: 'receipt-1',
      orgId: 'org-1',
      status: 'valid',
      number: 'BM-2026-000001',
      fileId: null,
      createdAt: new Date(),
      payment: {
        id: 'pay-1',
        orgId: 'org-1',
        leaseId: 'lease-1',
        amountPoisha: 100000n,
        method: 'cash',
        status: 'confirmed',
        reference: null,
        paidOn: new Date(),
        confirmedBy: 'user-1',
        submittedBy: 'user-1',
        allocations: [],
        lease: {
          tenants: [{ membership: { user: { fullName: 'Tenant A', email: 'tenant@example.com' } } }],
          unit: { label: '1A', building: { name: 'Building 1' } },
        },
      },
      org: { name: 'Org 1' },
    };

    const mockTx = {
      receipt: {
        findUniqueOrThrow: async () => receipt,
        updateMany: async () => ({ count: 0 }), // 0 updated because status changed/already has file
      },
      creditEntry: {
        findFirst: async () => null,
      },
      file: {
        create: async (args: { data: { id: string } }) => ({ id: args.data.id }),
        update: async (args: { where: { id: string } }) => {
          softDeletedFileId = args.where.id;
          return { id: args.where.id };
        },
      },
    };

    const mockPrisma = {
      $tx: async (_ctx: unknown, cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx),
    };

    // Spy renderHtmlToPdf to avoid invoking Puppeteer in this test
    vi.spyOn(service, 'renderHtmlToPdf').mockResolvedValue(Buffer.from('%PDF-1.4 test'));

    const result = await service.generateAndStoreReceiptPdf(
      mockPrisma as unknown as Parameters<typeof service.generateAndStoreReceiptPdf>[0],
      'receipt-1',
    );
    expect(result).toBeNull();
    expect(softDeletedFileId).toBeTruthy();
  });

  it('prints the Dhaka calendar day as the issue date (UTC 20:30 is already the next day in Dhaka)', async () => {
    const service = new PdfService();
    const receipt = {
      id: 'receipt-2',
      orgId: 'org-1',
      status: 'valid',
      number: 'BM-2026-000002',
      fileId: null,
      createdAt: new Date('2026-12-07T20:30:00Z'),
      payment: {
        id: 'pay-2',
        orgId: 'org-1',
        leaseId: 'lease-1',
        amountPoisha: 100000n,
        method: 'cash',
        status: 'confirmed',
        reference: null,
        paidOn: new Date('2026-12-08T00:00:00Z'),
        confirmedBy: 'user-1',
        submittedBy: 'user-1',
        allocations: [],
        lease: {
          tenants: [{ membership: { user: { fullName: 'Tenant A', email: 'tenant@example.com' } } }],
          unit: { label: '1A', building: { name: 'Building 1' } },
        },
      },
      org: { name: 'Org 1' },
    };
    const mockTx = {
      receipt: { findUniqueOrThrow: async () => receipt },
      creditEntry: { findFirst: async () => null },
    };
    const mockPrisma = {
      $tx: async (_ctx: unknown, cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx),
    };
    let html = '';
    vi.spyOn(service, 'renderHtmlToPdf').mockImplementation(async (h: string) => {
      html = h;
      throw new Error('stop after the HTML is built');
    });

    await expect(
      service.generateAndStoreReceiptPdf(
        mockPrisma as unknown as Parameters<typeof service.generateAndStoreReceiptPdf>[0],
        'receipt-2',
      ),
    ).rejects.toThrow('stop after');
    expect(html).toContain('Issued: 2026-12-08');
    expect(html).not.toContain('Issued: 2026-12-07');
  });
});
