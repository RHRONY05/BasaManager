import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { v2 as cloudinary } from 'cloudinary';
import { createLocalSignature, verifyLocalSignature, getStorage, CloudinaryStorageDriver } from './index.js';

describe('Storage configuration & LocalStorageDriver', () => {
  const secret = 'test-secret-12345';

  it('creates and verifies local signatures correctly', () => {
    const fileId = 'file-abc-123';
    const expMs = Date.now() + 60000;

    const sig = createLocalSignature(fileId, expMs, secret);
    expect(sig).toHaveLength(64);

    expect(verifyLocalSignature(fileId, expMs, sig, secret)).toBe(true);
    expect(verifyLocalSignature('other-file', expMs, sig, secret)).toBe(false);
    expect(verifyLocalSignature(fileId, expMs + 10, sig, secret)).toBe(false);
    expect(verifyLocalSignature(fileId, expMs, 'invalid-sig', secret)).toBe(false);
  });

  it('supports variant in signatures', () => {
    const fileId = 'file-abc-123';
    const expMs = Date.now() + 60000;

    const sigThumb = createLocalSignature(fileId, expMs, secret, 'thumb');
    const sigOriginal = createLocalSignature(fileId, expMs, secret);

    expect(sigThumb).not.toEqual(sigOriginal);
    expect(verifyLocalSignature(fileId, expMs, sigThumb, secret, 'thumb')).toBe(true);
    expect(verifyLocalSignature(fileId, expMs, sigThumb, secret)).toBe(false);
  });

  it('prevents path traversal in local storage driver', async () => {
    const driver = getStorage();
    await expect(
      driver.save({
        buffer: Buffer.from('hello'),
        mime: 'text/plain',
        publicId: '../../etc/passwd',
        resourceType: 'raw',
      }),
    ).rejects.toThrow('Path traversal detected');
  });

  it('saves, reads, signs and deletes local files', async () => {
    const driver = getStorage();
    const fileId = crypto.randomUUID();
    const publicId = `basamanager/test/org/org-1/document/${fileId}`;
    const buffer = Buffer.from('file-contents-test');
    const thumbBuffer = Buffer.from('thumb-contents-test');

    await driver.save({
      buffer,
      thumbBuffer,
      mime: 'image/png',
      publicId,
      fileId,
      resourceType: 'image',
    });

    // Read by publicId
    const readBuf = await driver.read(publicId);
    expect(readBuf.toString()).toEqual('file-contents-test');

    // Read by fileId
    const readOriginal = await driver.readById(fileId);
    expect(readOriginal).not.toBeNull();
    expect(readOriginal?.buffer.toString()).toEqual('file-contents-test');
    expect(readOriginal?.mime).toEqual('image/png');

    // Read by fileId (thumb)
    const readThumb = await driver.readById(fileId, 'thumb');
    expect(readThumb).not.toBeNull();
    expect(readThumb?.buffer.toString()).toEqual('thumb-contents-test');

    // Signed URLs
    const signedOriginal = await driver.getSignedUrl({
      fileId,
      publicId,
      resourceType: 'image',
      expiresInSeconds: 300,
    });
    expect(signedOriginal.url).toContain(`/api/files/local/${fileId}?exp=`);

    const signedThumb = await driver.getSignedUrl({
      fileId,
      publicId,
      resourceType: 'image',
      expiresInSeconds: 300,
      variant: 'thumb',
    });
    expect(signedThumb.url).toContain(`variant=thumb`);

    // Delete
    await driver.delete(publicId, 'image');
    const afterDelete = await driver.readById(fileId);
    expect(afterDelete).toBeNull();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cleans up byId files when primary path is already missing and propagates non-ENOENT unlink errors', async () => {
    const driver = getStorage();
    const fileId = crypto.randomUUID();
    const publicId = `basamanager/test/org/org-1/document/${fileId}`;

    await driver.save({
      buffer: Buffer.from('%PDF-1.4'),
      mime: 'application/pdf',
      publicId,
      fileId,
      resourceType: 'raw',
    });

    // Deleting when main path is missing (e.g. partial delete retry) should still remove byId files
    await driver.delete(publicId, 'raw');
    await expect(driver.readById(fileId)).resolves.toBeNull();
    await expect(driver.delete(publicId, 'raw')).resolves.toBeUndefined();

    // Non-ENOENT errors must propagate so callers can record retry
    const permErr = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
    vi.spyOn(fs, 'unlink').mockRejectedValueOnce(permErr);
    await expect(driver.delete(publicId, 'raw')).rejects.toThrow('Permission denied');
  });

  it('CloudinaryStorageDriver.delete destroys object and optional image thumbnail, throwing on failure result', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'demo';
    process.env.CLOUDINARY_API_KEY = 'key';
    process.env.CLOUDINARY_API_SECRET = 'secret';

    const destroySpy = vi.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });
    const driver = new CloudinaryStorageDriver();

    await driver.delete('basamanager/test/org/1/document/f1', 'image');
    expect(destroySpy).toHaveBeenCalledTimes(2);
    expect(destroySpy).toHaveBeenNthCalledWith(1, 'basamanager/test/org/1/document/f1', {
      resource_type: 'image',
      type: 'authenticated',
      invalidate: true,
    });
    expect(destroySpy).toHaveBeenNthCalledWith(2, 'basamanager/test/org/1/document/f1_thumb', {
      resource_type: 'image',
      type: 'authenticated',
      invalidate: true,
    });

    destroySpy.mockReset();
    destroySpy.mockResolvedValue({ result: 'not found' });
    await expect(driver.delete('basamanager/test/org/1/document/f2', 'raw')).resolves.toBeUndefined();
    expect(destroySpy).toHaveBeenCalledTimes(1);

    destroySpy.mockReset();
    destroySpy.mockResolvedValue({ result: 'error' });
    await expect(driver.delete('basamanager/test/org/1/document/f3', 'raw')).rejects.toThrow(
      'Cloudinary delete failed',
    );

    destroySpy.mockReset();
    destroySpy.mockResolvedValueOnce({ result: 'ok' }).mockResolvedValueOnce({ result: 'error' });
    await expect(driver.delete('basamanager/test/org/1/document/f4', 'image')).rejects.toThrow(
      'Cloudinary thumbnail delete failed',
    );
  });
});
