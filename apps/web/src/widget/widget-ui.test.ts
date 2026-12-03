// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetApi } from './widget-api';
import { ChatWidget } from './widget-ui';

const RUN = '7d1f6c1e-1111-4000-8000-000000000001';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function sse(events: Array<[string, unknown]>): Response {
  const text = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function mount(conversationId: string | null): ShadowRoot {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const api = new WidgetApi('https://app.example', 'emb_test', 'v'.repeat(32));
  const widget = new ChatWidget(host, api, { title: 'Help', greeting: 'Hi!', color: '#0f766e' }, 'emb_test', { visitor: 'v'.repeat(32), conversationId });
  widget.toggle(true);
  return host.shadowRoot!;
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('ChatWidget feedback', () => {
  it('puts thumbs under each restored answer, with the stored thumb pressed, and none under the greeting', async () => {
    vi.stubGlobal('fetch', async () =>
      json({ messages: [{ role: 'user', content: 'Refund?' }, { role: 'assistant', content: 'Within 30 days.', runId: RUN, rating: -1 }] }),
    );
    const root = mount('c1');
    await flush();
    const bars = root.querySelectorAll('.fb');
    expect(bars).toHaveLength(1);
    expect(bars[0]!.querySelector('button[aria-label="Not helpful"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('sends the thumb for a new answer to the feedback route with its run id', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/messages')) {
        return sse([
          ['reply.started', { conversationId: 'c1' }],
          ['reply.completed', { conversationId: 'c1', runId: RUN, answer: 'Within 30 days.' }],
        ]);
      }
      return json({ runId: RUN, rating: 1, comment: null });
    });
    const root = mount(null);
    root.querySelector('textarea')!.value = 'Refund?';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector('.fb')).not.toBeNull());
    root.querySelector<HTMLButtonElement>('.fb button[aria-label="Helpful"]')!.click();
    await flush();
    const sent = calls.find((c) => c.url.endsWith('/feedback'))!;
    expect(sent.url).toBe('https://app.example/api/v1/embed/emb_test/feedback');
    expect(sent.body).toEqual({ runId: RUN, rating: 1 });
  });
});

function mountWith(state: { visitor: string; conversationId: string | null }): ShadowRoot {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const api = new WidgetApi('https://app.example', 'emb_test', state.visitor);
  const widget = new ChatWidget(host, api, { title: 'Help', greeting: 'Hi!', color: '#0f766e' }, 'emb_test', state);
  widget.toggle(true);
  return host.shadowRoot!;
}

function ask(root: ShadowRoot, text: string): void {
  root.querySelector('textarea')!.value = text;
  root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
}

describe('ChatWidget reply stream', () => {
  it('tells the visitor when the reply stream ends before an answer or an error arrives', async () => {
    // The connection drops after reply.started: the stream simply ends.
    vi.stubGlobal('fetch', async () => sse([['reply.started', { conversationId: 'c1' }]]));
    const root = mount(null);
    ask(root, 'Refund?');
    await vi.waitFor(() => expect(root.querySelector('.typing')).toBeNull());
    await flush();
    expect(root.querySelector('.notice')?.textContent).toMatch(/connection was lost/i);
  });
});

describe('ChatWidget restore', () => {
  function deferredRestore(): { calls: string[]; release: () => void } {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/conversations/')) {
        await gate;
        return json({ messages: [{ role: 'user', content: 'Old question' }, { role: 'assistant', content: 'Old answer', runId: RUN, rating: null }] });
      }
      return sse([
        ['reply.started', { conversationId: 'c1' }],
        ['reply.completed', { conversationId: 'c1', runId: RUN, answer: 'New answer' }],
      ]);
    });
    return { calls, release };
  }

  const texts = (root: ShadowRoot): string[] => [...root.querySelectorAll('.msg')].map((m) => m.textContent ?? '');

  it('keeps the restored history above a message sent while it was still loading', async () => {
    const { release } = deferredRestore();
    const root = mountWith({ visitor: 'v'.repeat(32), conversationId: 'c1' });
    ask(root, 'New question');
    await flush();
    release();
    await flush();
    await flush();
    ask(root, root.querySelector('textarea')!.value || 'New question');
    await vi.waitFor(() => expect(texts(root)).toContain('New answer'));
    expect(texts(root)).toEqual(['Hi!', 'Old question', 'Old answer', 'New question', 'New answer']);
  });

  it('does not put the old turns into a new conversation started while they were loading', async () => {
    const { release } = deferredRestore();
    const state = { visitor: 'v'.repeat(32), conversationId: 'c1' as string | null };
    const root = mountWith(state);
    root.querySelector<HTMLButtonElement>('.new')!.click();
    release();
    await flush();
    await flush();
    const shown = texts(root);
    // Either the start-over won (no old turns) or it was held off (old turns, same conversation).
    if (shown.includes('Old question')) expect(state.conversationId).toBe('c1');
    else expect(shown).toEqual(['Hi!']);
  });
});
