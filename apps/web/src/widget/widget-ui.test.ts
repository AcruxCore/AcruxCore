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

  it.each([
    ['the network fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server answers 502', () => Promise.resolve(json({ error: { message: 'Bad gateway', code: 'BAD_GATEWAY' } }, 502))],
    ['the visitor is rate limited', () => Promise.resolve(json({ error: { message: 'Slow down', code: 'RATE_LIMITED' } }, 429))],
  ])('keeps the conversation, and says so, when loading it fails because %s', async (_why, answer) => {
    vi.stubGlobal('fetch', answer);
    const state = { visitor: 'v'.repeat(32), conversationId: 'c1' as string | null };
    const root = mountWith(state);
    for (let i = 0; i < 5; i++) await flush();
    expect(state.conversationId).toBe('c1');
    expect(root.querySelector('.notice')?.textContent).toMatch(/could not load/i);
  });

  it('starts a new conversation silently when the stored one is gone', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(json({ error: { message: 'Conversation not found.', code: 'NOT_FOUND' } }, 404)));
    const state = { visitor: 'v'.repeat(32), conversationId: 'c1' as string | null };
    const root = mountWith(state);
    await vi.waitFor(() => expect(state.conversationId).toBeNull());
    expect(texts(root)).toEqual(['Hi!']);
  });
});

describe('ChatWidget live chat', () => {
  function liveFetch(opts: { events?: () => Response; conversation?: unknown } = {}) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.endsWith('/messages')) {
        return sse([
          ['reply.started', { conversationId: 'c1' }],
          ['reply.completed', { conversationId: 'c1', runId: RUN, answer: 'Let me get the team.', mode: 'waiting' }],
        ]);
      }
      if (url.endsWith('/events')) return opts.events ? opts.events() : sse([['mode', { mode: 'waiting' }]]);
      return json(opts.conversation ?? { mode: 'agent', member: null, messages: [] });
    });
    return calls;
  }

  it('opens the live channel when a reply leaves the chat waiting', async () => {
    const calls = liveFetch();
    const root = mount(null);
    root.querySelector('textarea')!.value = 'Human please';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(calls.some((u) => u.endsWith('/c1/events') || u.includes('/conversations/c1/events'))).toBe(true));
    expect(root.querySelector('.waiting')!.textContent).toContain('Waiting for the team…');
    expect(root.querySelector('.waiting')!.textContent).toMatch(/0:0\d/);
  });

  it('shows a member message with the first name, as plain text', async () => {
    liveFetch({
      events: () =>
        sse([
          ['mode', { mode: 'human', member: { firstName: 'Sara' } }],
          ['message', { id: 'm1', kind: 'event', content: 'Sara joined the chat', createdAt: 'x' }],
          ['message', { id: 'm2', kind: 'member', content: '<img src=x onerror=1>Hi', member: { firstName: 'Sara' }, createdAt: 'x' }],
        ]),
    });
    const root = mount(null);
    root.querySelector('textarea')!.value = 'Human please';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector('.member')).not.toBeNull());
    const m = root.querySelector('.member')!;
    expect(m.querySelector('.mname')!.textContent).toBe('Sara');
    expect(m.querySelector('.avatar')!.textContent).toBe('S');
    expect(m.querySelector('.mtext')!.textContent).toBe('<img src=x onerror=1>Hi');
    expect(m.querySelector('img')).toBeNull();
    expect(root.querySelector('.event')!.textContent).toBe('Sara joined the chat');
    expect(root.querySelector('.waiting')).toBeNull();
    expect(root.querySelectorAll('.fb')).toHaveLength(1);
  });

  it('restores a waiting chat with the waiting line and member rows', async () => {
    const calls = liveFetch({
      conversation: { mode: 'waiting', member: null, messages: [{ role: 'user', content: 'Hi' }, { role: 'event', content: 'Waiting.', id: 'e1' }] },
    });
    const root = mount('c1');
    await vi.waitFor(() => expect(root.querySelector('.waiting')).not.toBeNull());
    expect(root.querySelector('.event')!.textContent).toBe('Waiting.');
    await vi.waitFor(() => expect(calls.some((u) => u.endsWith('/events'))).toBe(true));
  });

  it('keeps the waiting line below a message the visitor sends while waiting', async () => {
    // Event rows go above the waiting line; a visitor message below it would end up above a
    // later event row it was sent before.
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/messages')) return sse([['message.stored', { conversationId: 'c1' }]]);
      if (url.endsWith('/events')) return sse([['mode', { mode: 'waiting' }]]);
      return json({ mode: 'waiting', member: null, messages: [{ role: 'user', content: 'A person please' }] });
    });
    const root = mount('c1');
    await vi.waitFor(() => expect(root.querySelector('.waiting')).not.toBeNull());
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false));
    ask(root, 'hello?');
    await vi.waitFor(() => expect(root.querySelector('.log')!.textContent).toContain('hello?'));
    const log = root.querySelector('.log')!;
    expect(log.lastElementChild!.classList.contains('waiting')).toBe(true);
  });

  it('counts the restored waiting timer from when the wait started, not from the reload', async () => {
    liveFetch({
      conversation: { mode: 'waiting', member: null, waitingSince: new Date(Date.now() - 110_000).toISOString(), messages: [{ role: 'user', content: 'Hi' }] },
    });
    const root = mount('c1');
    await vi.waitFor(() => expect(root.querySelector('.waiting')).not.toBeNull());
    expect(root.querySelector('.waiting')!.textContent).toMatch(/1:5\d/);
  });

  it('removes the waiting line when the mode returns to agent', async () => {
    liveFetch({ events: () => sse([['mode', { mode: 'waiting' }], ['mode', { mode: 'agent' }]]) });
    const root = mount(null);
    root.querySelector('textarea')!.value = 'Human please';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    await flush();
    await flush();
    expect(root.querySelector('.waiting')).toBeNull();
  });

  it('removes the waiting line when the events stream is refused', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/messages')) {
        return sse([['reply.completed', { conversationId: 'c1', runId: RUN, answer: 'Asking.', mode: 'waiting' }]]);
      }
      if (url.endsWith('/events')) return json({ error: { message: 'gone', code: 'NOT_FOUND' } }, 404);
      return json({ mode: 'agent', member: null, messages: [] });
    });
    const root = mount(null);
    root.querySelector('textarea')!.value = 'Human please';
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector('.log')!.textContent).toContain('Asking.'));
    await vi.waitFor(() => expect(root.querySelector('.waiting')).toBeNull());
    expect(root.querySelector('.waiting')).toBeNull();
  });
});
