import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { withImageLock, processImage } from './files.service';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('V16 review #7: one image job at a time', () => {
  it('two jobs never overlap: the second starts after the first ends', async () => {
    const events: string[] = [];
    const job = (name: string, ms: number) => async () => {
      events.push(`${name}:start`);
      await tick(ms);
      events.push(`${name}:end`);
      return name;
    };
    const results = await Promise.all([withImageLock(job('a', 40)), withImageLock(job('b', 5))]);
    expect(results).toEqual(['a', 'b']);
    expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  });

  it('a failing job does not block the next one', async () => {
    const failed = withImageLock(async () => {
      throw new Error('boom');
    });
    await expect(failed).rejects.toThrow('boom');
    await expect(withImageLock(async () => 'next')).resolves.toBe('next');
  });

  it('processImage goes through the lock (parallel calls both succeed)', async () => {
    const img = await sharp({ create: { width: 50, height: 40, channels: 3, background: '#336699' } })
      .png()
      .toBuffer();
    const [x, y] = await Promise.all([processImage(img), processImage(img)]);
    expect(x.mime).toBe('image/png');
    expect(y.mime).toBe('image/png');
  });
});
