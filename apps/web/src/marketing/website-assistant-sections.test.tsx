// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VideoFigure } from './website-assistant-sections';
import { WEBSITE_ASSISTANT_VIDEO } from './demo-video';

afterEach(cleanup);

describe('VideoFigure', () => {
  it('renders nothing while the video has no URL', () => {
    const { container } = render(<VideoFigure video={{ ...WEBSITE_ASSISTANT_VIDEO, url: '' }} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders the video with its captions on once the URL is set', () => {
    const { container } = render(
      <VideoFigure video={{ ...WEBSITE_ASSISTANT_VIDEO, url: 'https://media.example/demo.mp4' }} />,
    );
    expect(container.querySelector('source')?.getAttribute('src')).toBe('https://media.example/demo.mp4');
    const track = container.querySelector('track');
    expect(track?.getAttribute('src')).toBe(WEBSITE_ASSISTANT_VIDEO.captions);
    expect(track?.hasAttribute('default')).toBe(true);
  });
});
