import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';
import { detectMime, processImage, FilesService } from './files.service.js';
import { ApiError } from '../../lib/ApiError.js';
import type { Db } from '../../config/db.js';
import type { FileKind } from '@bm/shared/enums';

describe('FilesService & detectMime & processImage', () => {
  it('detects PNG, JPEG, WebP, PDF correctly', async () => {
    const png = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();
    expect(await detectMime(png)).toEqual({ mime: 'image/png', format: 'png', resourceType: 'image' });

    const jpg = await sharp({
      create: { width: 10, height: 10, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .jpeg()
      .toBuffer();
    expect(await detectMime(jpg)).toEqual({ mime: 'image/jpeg', format: 'jpg', resourceType: 'image' });

    const webp = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
    })
      .webp()
      .toBuffer();
    expect(await detectMime(webp)).toEqual({ mime: 'image/webp', format: 'webp', resourceType: 'image' });

    const pdf = Buffer.from('%PDF-1.4 header');
    expect(await detectMime(pdf)).toEqual({ mime: 'application/pdf', format: 'pdf', resourceType: 'raw' });
  });

  it('rejects executable files with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const exe = Buffer.from([0x4d, 0x5a, 0x90, 0x00]);
    await expect(detectMime(exe)).rejects.toThrow(ApiError);
    try {
      await detectMime(exe);
    } catch (err) {
      expect((err as ApiError).status).toBe(415);
      expect((err as ApiError).message).toContain('Executable files');
    }
  });

  it('rejects unknown binary types with 415', async () => {
    const random = Buffer.from([0x12, 0x34, 0x56, 0x78]);
    await expect(detectMime(random)).rejects.toThrow(ApiError);
    try {
      await detectMime(random);
    } catch (err) {
      expect((err as ApiError).status).toBe(415);
    }
  });

  it('rejects corrupt image files with 415 in processImage', async () => {
    const corruptJpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x00, 0x00,
    ]);
    await expect(processImage(corruptJpeg)).rejects.toThrow('Corrupt or unreadable image file');
  });

  it('strips EXIF metadata and produces 400px thumbnail in processImage', async () => {
    // Generate image with EXIF metadata
    const source = await sharp({
      create: { width: 500, height: 500, channels: 3, background: { r: 100, g: 100, b: 100 } },
    })
      .withMetadata({
        exif: {
          IFD0: {
            Copyright: 'Secret Location GPS Data',
          },
        },
      })
      .jpeg()
      .toBuffer();

    const { processedBuffer, thumbBuffer, mime, format } = await processImage(source);
    expect(mime).toBe('image/jpeg');
    expect(format).toBe('jpg');

    // Verify EXIF is stripped
    const processedMeta = await sharp(processedBuffer).metadata();
    expect(processedMeta.exif).toBeUndefined();

    // Verify thumbnail dimensions (<= 400px)
    const thumbMeta = await sharp(thumbBuffer).metadata();
    expect(thumbMeta.width).toBeLessThanOrEqual(400);
    expect(thumbMeta.height).toBeLessThanOrEqual(400);
  });

  describe('FilesService methods', () => {
    const mockTx = {
      file: {
        create: vi.fn(),
        findFirst: vi.fn(),
      },
      caretakerBuilding: {
        findMany: vi.fn(),
      },
      payment: {
        findFirst: vi.fn(),
      },
      receipt: {
        findFirst: vi.fn(),
      },
      leaseTenant: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
      },
      maintenanceEvent: {
        findFirst: vi.fn(),
      },
      document: {
        findFirst: vi.fn(),
      },
    };

    const mockPrisma = {
      $tx: vi.fn().mockImplementation((_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new FilesService(mockPrisma);

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('rejects uploads with forbidden kinds', async () => {
      const buf = Buffer.from('%PDF-1.4');
      await expect(
        service.uploadFile({
          orgId: 'org-1',
          userId: 'u-1',
          kind: 'receipt_pdf' as unknown as FileKind,
          buffer: buf,
        }),
      ).rejects.toThrow('Invalid or forbidden file kind for user upload');
    });

    it('rejects uploads exceeding 5 MB', async () => {
      const hugeBuf = Buffer.alloc(6 * 1024 * 1024);
      await expect(
        service.uploadFile({
          orgId: 'org-1',
          userId: 'u-1',
          kind: 'payment_proof',
          buffer: hugeBuf,
        }),
      ).rejects.toThrow('File exceeds 5 MB limit');
    });

    it('rejects uploads when declared mimetype mismatches content', async () => {
      const png = await sharp({
        create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();

      await expect(
        service.uploadFile({
          orgId: 'org-1',
          userId: 'u-1',
          kind: 'payment_proof',
          buffer: png,
          declaredMime: 'application/pdf',
        }),
      ).rejects.toThrow('Declared mimetype');
    });

    it('successfully uploads valid image with processing', async () => {
      const png = await sharp({
        create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();

      mockTx.file.create.mockResolvedValue({
        id: 'file-123',
        publicId: 'basamanager/test/org/org-1/payment_proof/file-123',
        kind: 'payment_proof',
        sizeBytes: png.length,
        mime: 'image/png',
      });

      const res = await service.uploadFile({
        orgId: 'org-1',
        userId: 'u-1',
        kind: 'payment_proof',
        buffer: png,
      });

      expect(res.fileId).toBe('file-123');
      expect(mockTx.file.create).toHaveBeenCalled();
    });

    it('getFileSignedUrl rejects caretaker accessing document', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-1',
        orgId: 'org-1',
        kind: 'document',
        resourceType: 'raw',
        format: 'pdf',
      });

      await expect(
        service.getFileSignedUrl({
          fileId: 'f-1',
          orgId: 'org-1',
          userId: 'c-1',
          role: 'caretaker',
        }),
      ).rejects.toThrow('File not found');
    });

    it('getFileSignedUrl rejects caretaker for unassigned building payment proof', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-1',
        orgId: 'org-1',
        kind: 'payment_proof',
        resourceType: 'image',
        format: 'jpg',
        uploadedBy: 'other-user',
      });
      mockTx.caretakerBuilding.findMany.mockResolvedValue([{ buildingId: 'b-assigned' }]);
      mockTx.payment.findFirst.mockResolvedValue(null);

      await expect(
        service.getFileSignedUrl({
          fileId: 'f-1',
          orgId: 'org-1',
          userId: 'c-1',
          role: 'caretaker',
        }),
      ).rejects.toThrow('File not found');
    });

    it('getFileSignedUrl allows caretaker accessing maintenance photo in assigned building', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-maint',
        orgId: 'org-1',
        kind: 'maintenance_photo',
        resourceType: 'image',
        format: 'jpg',
        publicId: 'basamanager/test/org/org-1/maintenance_photo/f-maint',
        uploadedBy: 'other-user',
      });
      mockTx.caretakerBuilding.findMany.mockResolvedValue([{ buildingId: 'b-1' }]);
      mockTx.maintenanceEvent.findFirst.mockResolvedValue({
        id: 'evt-1',
        fileId: 'f-maint',
      });

      const res = await service.getFileSignedUrl({
        fileId: 'f-maint',
        orgId: 'org-1',
        userId: 'c-1',
        role: 'caretaker',
      });
      expect(res).toHaveProperty('url');
    });

    it('getFileSignedUrl rejects caretaker for statement_pdf or unassigned maintenance photo', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-stmt',
        orgId: 'org-1',
        kind: 'statement_pdf',
        resourceType: 'raw',
        format: 'pdf',
      });
      mockTx.caretakerBuilding.findMany.mockResolvedValue([{ buildingId: 'b-1' }]);

      await expect(
        service.getFileSignedUrl({
          fileId: 'f-stmt',
          orgId: 'org-1',
          userId: 'c-1',
          role: 'caretaker',
        }),
      ).rejects.toThrow('File not found');
    });

    it('getFileSignedUrl allows tenant accessing their own uploaded file', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-1',
        orgId: 'org-1',
        kind: 'payment_proof',
        resourceType: 'image',
        format: 'jpg',
        publicId: 'basamanager/test/org/org-1/payment_proof/f-1',
        uploadedBy: 'tenant-1',
      });

      const res = await service.getFileSignedUrl({
        fileId: 'f-1',
        orgId: 'org-1',
        userId: 'tenant-1',
        role: 'tenant',
      });

      expect(res).toHaveProperty('url');
    });

    it('rejects caretaker uploading kind=document', async () => {
      const pdf = Buffer.from('%PDF-1.4 header');
      await expect(
        service.uploadFile({
          orgId: 'org-1',
          userId: 'c-1',
          role: 'caretaker',
          kind: 'document',
          buffer: pdf,
        }),
      ).rejects.toThrow('Caretakers cannot upload document files');
    });

    it('rejects WebP files for kind=document with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
      const webp = await sharp({
        create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
      })
        .webp()
        .toBuffer();

      await expect(
        service.uploadFile({
          orgId: 'org-1',
          userId: 'u-1',
          role: 'landlord',
          kind: 'document',
          buffer: webp,
          declaredMime: 'image/webp',
        }),
      ).rejects.toThrow('Documents must be uploaded as PDF, JPEG, or PNG files');
    });

    it('getFileSignedUrl allows tenant attached to document lease and denies caretaker or unrelated tenant', async () => {
      mockTx.file.findFirst.mockResolvedValue({
        id: 'f-doc',
        orgId: 'org-1',
        kind: 'document',
        resourceType: 'raw',
        format: 'pdf',
        publicId: 'basamanager/test/org/org-1/document/f-doc',
        uploadedBy: 'landlord-1',
      });
      mockTx.leaseTenant.findMany.mockResolvedValue([{ leaseId: 'lease-1' }]);
      mockTx.payment.findFirst.mockResolvedValue(null);
      mockTx.receipt.findFirst.mockResolvedValue(null);
      mockTx.document.findFirst.mockResolvedValueOnce({ id: 'doc-1', fileId: 'f-doc', leaseId: 'lease-1' });

      const tenantRes = await service.getFileSignedUrl({
        fileId: 'f-doc',
        orgId: 'org-1',
        userId: 'tenant-1',
        role: 'tenant',
      });
      expect(tenantRes).toHaveProperty('url');

      mockTx.document.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.getFileSignedUrl({
          fileId: 'f-doc',
          orgId: 'org-1',
          userId: 'tenant-2',
          role: 'tenant',
        }),
      ).rejects.toThrow('File not found');

      await expect(
        service.getFileSignedUrl({
          fileId: 'f-doc',
          orgId: 'org-1',
          userId: 'caretaker-1',
          role: 'caretaker',
        }),
      ).rejects.toThrow('File not found');
    });

    it('returns rendering status for placeholder statement_pdf and signed url when ready', async () => {
      mockTx.file.findFirst.mockResolvedValueOnce({
        id: 'f-stmt-pending',
        orgId: 'org-1',
        kind: 'statement_pdf',
        resourceType: 'raw',
        format: 'pdf',
        publicId: 'basamanager/test/org/org-1/statement_pdf/f-stmt-pending',
        sizeBytes: 0,
        sha256: '',
        uploadedBy: 'landlord-1',
      });

      const pendingRes = await service.getFileSignedUrl({
        fileId: 'f-stmt-pending',
        orgId: 'org-1',
        userId: 'landlord-1',
        role: 'landlord',
      });
      expect(pendingRes).toEqual({ status: 'rendering' });

      mockTx.file.findFirst.mockResolvedValueOnce({
        id: 'f-stmt-pending',
        orgId: 'org-1',
        kind: 'statement_pdf',
        resourceType: 'raw',
        format: 'pdf',
        publicId: 'basamanager/test/org/org-1/statement_pdf/f-stmt-pending',
        sizeBytes: 2048,
        sha256: 'abc123',
        uploadedBy: 'landlord-1',
      });

      const readyRes = await service.getFileSignedUrl({
        fileId: 'f-stmt-pending',
        orgId: 'org-1',
        userId: 'landlord-1',
        role: 'landlord',
      });
      expect(readyRes).toEqual(
        expect.objectContaining({ url: expect.any(String), expiresAt: expect.any(String) }),
      );
    });

    it('serveLocalFile verifies expiration and signature', async () => {
      await expect(
        service.serveLocalFile({
          fileId: 'f-1',
          exp: String(Date.now() - 10000), // expired
          sig: 'some-sig',
        }),
      ).rejects.toThrow('Signed URL expired');
    });
  });
});

describe('V16 M2: decompression bomb', () => {
  it('rejects a 16000x16000 PNG (256 Mpx, tiny on the wire) as 415 UNSUPPORTED_MEDIA_TYPE instead of decoding it', async () => {
    // One flat colour: compresses to a few hundred KB, but decodes to 768 MB of RGB.
    const bomb = await sharp({
      create: { width: 16000, height: 16000, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);

    const err = await processImage(bomb).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(415);
    expect((err as ApiError).code).toBe('UNSUPPORTED_MEDIA_TYPE');
  }, 120_000);

  it('still accepts a normal large-ish image (4000x3000) under the 40 Mpx cap', async () => {
    const big = await sharp({
      create: { width: 4000, height: 3000, channels: 3, background: { r: 200, g: 100, b: 50 } },
    })
      .jpeg()
      .toBuffer();
    const out = await processImage(big);
    expect(out.mime).toBe('image/jpeg');
  }, 60_000);
});
