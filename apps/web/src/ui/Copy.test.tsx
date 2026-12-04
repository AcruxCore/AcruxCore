// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyButton } from './Copy';

/**
 * A dashboard opened over plain HTTP on a LAN address (a self-hosted install,
 * or a phone on the dev server) is not a secure context: the browser leaves
 * `navigator.clipboard` undefined there. jsdom has no clipboard either, so these
 * tests run exactly that case; `execCommand` is defined per test because jsdom
 * does not implement it.
 */
describe('CopyButton without the Clipboard API (plain-HTTP page)', () => {
  let copied: string | null;

  beforeEach(() => {
    copied = null;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });

  afterEach(() => {
    cleanup();
    // jsdom has no execCommand of its own; remove the per-test one.
    delete (document as { execCommand?: unknown }).execCommand;
  });

  it('copies through the selection fallback and says Copied', async () => {
    document.execCommand = vi.fn((cmd: string) => {
      copied = cmd === 'copy' ? (document.activeElement as HTMLTextAreaElement).value : null;
      return true;
    });
    render(<CopyButton value="<script src=x></script>" label="Copy code" />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));

    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(copied).toBe('<script src=x></script>');
    // The helper text box is removed again.
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('says the copy failed when the browser refuses both ways', async () => {
    document.execCommand = vi.fn(() => false);
    render(<CopyButton value="abc" label="Copy code" />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));

    expect(await screen.findByRole('button', { name: 'Copy failed' })).toBeTruthy();
  });
});
