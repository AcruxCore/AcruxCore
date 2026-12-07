// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveChatSection } from './LiveChatSection';

const WARNING = "Visitors who miss your team can't leave their contact details.";

function renderSection(props: Partial<Parameters<typeof LiveChatSection>[0]> = {}) {
  const onEnabledChange = vi.fn();
  const onWaitSecondsChange = vi.fn();
  render(
    <LiveChatSection
      enabled
      onEnabledChange={onEnabledChange}
      waitSeconds="120"
      onWaitSecondsChange={onWaitSecondsChange}
      leadCapture={false}
      {...props}
    />,
  );
  return { onEnabledChange, onWaitSecondsChange };
}

afterEach(cleanup);

describe('LiveChatSection', () => {
  it('warns that missed visitors cannot leave details when lead capture is off', () => {
    renderSection({ leadCapture: false });
    expect(screen.getByText('Live chat with your team')).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it('shows no warning when lead capture is on', () => {
    renderSection({ leadCapture: true });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('shows no warning and no wait limit while live chat is off', () => {
    renderSection({ enabled: false, leadCapture: false });
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.queryByLabelText('Wait limit (seconds)')).toBeNull();
  });

  it('reports the switch and the wait limit to the form', () => {
    const { onEnabledChange, onWaitSecondsChange } = renderSection();
    fireEvent.click(screen.getByRole('switch', { name: 'Live chat with your team' }));
    expect(onEnabledChange).toHaveBeenCalledWith(false);
    const input = screen.getByLabelText('Wait limit (seconds)') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '90' } });
    expect(onWaitSecondsChange).toHaveBeenCalledWith('90');
  });

  it.each(['', '20', '601', '45.5'])('says the wait limit %j is not allowed', (value) => {
    renderSection({ waitSeconds: value });
    expect(screen.getByText('Enter a whole number of seconds from 30 to 600.')).toBeTruthy();
  });

  it('accepts the ends of the range', () => {
    renderSection({ waitSeconds: '30' });
    expect(screen.queryByText('Enter a whole number of seconds from 30 to 600.')).toBeNull();
    cleanup();
    renderSection({ waitSeconds: '600' });
    expect(screen.queryByText('Enter a whole number of seconds from 30 to 600.')).toBeNull();
  });
});
