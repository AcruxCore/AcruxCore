// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_VIDEO } from './demo-video';
import { VideoDialogLink } from './video-dialog';

afterEach(cleanup);

describe('VideoDialogLink', () => {
  it('is a real link to the MP4, so it works before JavaScript runs', () => {
    render(<VideoDialogLink video={HOME_VIDEO}>Watch the demo</VideoDialogLink>);
    expect(screen.getByRole('link', { name: 'Watch the demo' }).getAttribute('href')).toBe(HOME_VIDEO.url);
  });

  it('opens the player in a modal dialog and pauses it on close', () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    const play = vi.fn(() => Promise.resolve());
    const pause = vi.fn();
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
    Object.assign(HTMLMediaElement.prototype, { play, pause });

    const { container } = render(<VideoDialogLink video={HOME_VIDEO}>Watch the demo</VideoDialogLink>);
    const followed = fireEvent.click(screen.getByRole('link', { name: 'Watch the demo' }));
    expect(followed).toBe(false);
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
    expect(container.querySelector('dialog source')?.getAttribute('src')).toBe(HOME_VIDEO.url);
    expect(container.querySelector('dialog track')?.getAttribute('src')).toBe(HOME_VIDEO.captions);

    fireEvent.click(screen.getByRole('button', { name: 'Close video', hidden: true }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
  });
});
