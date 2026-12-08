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

  it('records the original state and locks again a button the app re-enables while offline', async () => {
    render(
      <>
        <OfflineWriteLock />
        <button type="button" data-writes>
          Mark read
        </button>
      </>,
    );
    const button = document.querySelector('button')!;
    await act(async () => setOnline(false));
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('data-offline-locked')).toBe('was-enabled');

    // React re-renders it with disabled={false} (a mutation settled): the attribute observer locks it again.
    await act(async () => {
      button.disabled = false;
      await Promise.resolve();
    });
    expect(button.disabled).toBe(true);

    await act(async () => setOnline(true));
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute('data-offline-locked')).toBe(false);
  });

  it('leaves read-only forms alone (data-reads on the button or the form)', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <form data-reads><button type="submit">Search</button></form>
      <button type="submit" data-reads>Filter</button>
      <form><button type="submit">Save</button></form>`;
    applyWriteLock(root, true);
    const [search, filter, save] = Array.from(root.querySelectorAll('button'));
    expect(search!.disabled).toBe(false);
    expect(filter!.disabled).toBe(false);
    expect(save!.disabled).toBe(true);
  });

  it('applyWriteLock is a no-op online', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button type="submit">Save</button>';
    applyWriteLock(root, false);
    expect(root.querySelector('button')!.disabled).toBe(false);
  });
});
