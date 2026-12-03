// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { feedbackBar, type SendFeedback } from './widget-feedback';

function recorder(fail = false): { calls: Array<[number, string | undefined]>; send: SendFeedback } {
  const calls: Array<[number, string | undefined]> = [];
  return {
    calls,
    send: async (rating, comment) => {
      calls.push([rating, comment]);
      if (fail) throw new Error('offline');
    },
  };
}

function thumb(bar: HTMLElement, label: 'Helpful' | 'Not helpful'): HTMLButtonElement {
  return bar.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('feedbackBar', () => {
  it('sends the thumb at once and opens the comment box', async () => {
    const { calls, send } = recorder();
    const bar = feedbackBar(document, null, send);
    expect(bar.querySelector('textarea')).toBeNull();
    thumb(bar, 'Not helpful').click();
    await flush();
    expect(calls).toEqual([[-1, undefined]]);
    expect(thumb(bar, 'Not helpful').getAttribute('aria-pressed')).toBe('true');
    expect(thumb(bar, 'Helpful').getAttribute('aria-pressed')).toBe('false');
    expect(bar.querySelector('textarea')!.placeholder).toBe('What was wrong? (optional)');
  });

  it('scrolls the comment box into view when it opens', async () => {
    const scrolled: Element[] = [];
    const spy = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    Element.prototype.scrollIntoView = spy;
    const bar = feedbackBar(document, null, recorder().send);
    thumb(bar, 'Not helpful').click();
    await flush();
    expect(scrolled).toContain(bar.querySelector('form'));
  });

  it('sends the comment with the thumb and thanks the visitor', async () => {
    const { calls, send } = recorder();
    const bar = feedbackBar(document, null, send);
    thumb(bar, 'Helpful').click();
    await flush();
    bar.querySelector('textarea')!.value = '  Clear answer.  ';
    bar.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(calls).toEqual([
      [1, undefined],
      [1, 'Clear answer.'],
    ]);
    expect(bar.querySelector('textarea')).toBeNull();
    expect(bar.textContent).toContain('Thanks for your feedback.');
  });

  it('changes the thumb when the other one is clicked', async () => {
    const { calls, send } = recorder();
    const bar = feedbackBar(document, null, send);
    thumb(bar, 'Helpful').click();
    await flush();
    thumb(bar, 'Not helpful').click();
    await flush();
    expect(calls).toEqual([
      [1, undefined],
      [-1, undefined],
    ]);
    expect(thumb(bar, 'Helpful').getAttribute('aria-pressed')).toBe('false');
    expect(thumb(bar, 'Not helpful').getAttribute('aria-pressed')).toBe('true');
  });

  it('shows a stored thumb as pressed without opening the comment box', () => {
    const bar = feedbackBar(document, 1, recorder().send);
    expect(thumb(bar, 'Helpful').getAttribute('aria-pressed')).toBe('true');
    expect(bar.querySelector('textarea')).toBeNull();
  });

  it('puts the thumb back and says so when sending fails', async () => {
    const { send } = recorder(true);
    const bar = feedbackBar(document, null, send);
    thumb(bar, 'Helpful').click();
    await flush();
    expect(thumb(bar, 'Helpful').getAttribute('aria-pressed')).toBe('false');
    expect(bar.querySelector('textarea')).toBeNull();
    expect(bar.textContent).toContain('Could not send your feedback. Please try again.');
  });
  it('sends a quick second thumb only after the first has landed, so the last click is what is stored', async () => {
    // The server keeps one row per answer, last write wins. Two requests in flight at once can
    // land in either order, so the bar must never have more than one in flight.
    let inFlight = 0;
    let maxInFlight = 0;
    const releases: Array<() => void> = [];
    const landed: number[] = [];
    const send: SendFeedback = (rating) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<void>((resolve) =>
        releases.push(() => {
          landed.push(rating);
          inFlight -= 1;
          resolve();
        }),
      );
    };
    const bar = feedbackBar(document, null, send);
    thumb(bar, 'Helpful').click();
    thumb(bar, 'Not helpful').click();
    await flush();
    // Let whatever is in flight land, newest first, the way a reordering network would.
    while (releases.length > 0) {
      releases.pop()!();
      await flush();
    }
    expect(maxInFlight).toBe(1);
    expect(landed).toEqual([1, -1]);
    expect(thumb(bar, 'Not helpful').getAttribute('aria-pressed')).toBe('true');
    expect(bar.querySelector('textarea')!.placeholder).toBe('What was wrong? (optional)');
  });
});
