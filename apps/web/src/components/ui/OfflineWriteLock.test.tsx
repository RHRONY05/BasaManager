import { describe, it, expect, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { OfflineWriteLock, applyWriteLock } from './OfflineWriteLock';

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value });
  window.dispatchEvent(new Event(value ? 'online' : 'offline'));
}

describe('OfflineWriteLock (V16)', () => {
  afterEach(() => setOnline(true));

  it('disables submit and data-writes buttons offline, and restores only those it disabled', async () => {
    render(
      <>
        <OfflineWriteLock />
        <button type="submit">Save</button>
        <button type="button" data-writes>
          Pay
        </button>
        <button type="button">Cancel</button>
        <button type="submit" disabled>
          Busy
        </button>
      </>,
    );
    const [save, pay, cancel, busy] = Array.from(document.querySelectorAll('button'));

    await act(async () => setOnline(false));
    expect(save!.disabled).toBe(true);
    expect(pay!.disabled).toBe(true);
    expect(cancel!.disabled).toBe(false);

    // A button added while offline is locked too.
    const late = document.createElement('button');
    late.type = 'submit';
    await act(async () => {
      document.body.appendChild(late);
      await Promise.resolve();
    });
    expect(late.disabled).toBe(true);

    await act(async () => setOnline(true));
    expect(save!.disabled).toBe(false);
    expect(pay!.disabled).toBe(false);
    expect(late.disabled).toBe(false);
    expect(busy!.disabled).toBe(true); // the app's own disabled state is never overridden
    late.remove();
  });

  it('applyWriteLock is a no-op online', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button type="submit">Save</button>';
    applyWriteLock(root, false);
    expect(root.querySelector('button')!.disabled).toBe(false);
  });
});
