// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetApi } from './widget-api';
import { LiveChannel, SeenRows, type LiveRow } from './widget-live';

afterEach(() => {
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function sse(events: Array<[string, unknown]>): Response {
  return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const api = (): WidgetApi => new WidgetApi('https://app.example', 'emb_test', 'v'.repeat(32));

describe('LiveChannel', () => {
  it('refetches the conversation after a dropped stream and draws only rows not yet shown', async () => {
    let streams = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/events')) {
        streams++;
        if (streams === 1) {
          return sse([
            ['mode', { mode: 'human', member: { firstName: 'Sara' } }],
            ['message', { id: 'm1', kind: 'member', content: 'Hello', member: { firstName: 'Sara' }, createdAt: 'x' }],
          ]);
        }
        return sse([['mode', { mode: 'agent' }]]);
      }
      return json({
        mode: 'human',
        member: { firstName: 'Sara' },
        messages: [
          { id: 'm1', role: 'member', content: 'Hello', name: 'Sara' },
          { id: 'm2', role: 'member', content: 'Are you there?', name: 'Sara' },
        ],
      });
    });
    const rows: LiveRow[] = [];
    const modes: string[] = [];
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: (m) => modes.push(m), onRow: (r) => rows.push(r), onClosed: () => {} }, [1]);
    ch.open('c1');
    await vi.waitFor(() => expect(modes).toContain('agent'));
    expect(rows.map((r) => r.content)).toEqual(['Hello', 'Are you there?']);
    expect(streams).toBe(2);
    expect(ch.isOpen).toBe(false);
  });

  it('draws rows published before the stream subscribed, on the first open too', async () => {
    // A teammate can take the chat and write while the agent's reply is still streaming. Those rows
    // are published before the widget subscribes, so only the conversation read can deliver them.
    let reads = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/events')) return sse([['mode', { mode: 'human', member: { firstName: 'Sara' } }]]);
      reads++;
      return json({
        mode: 'human',
        member: { firstName: 'Sara' },
        messages: [
          { id: 'e1', role: 'event', content: 'Sara joined the chat' },
          { id: 'm1', role: 'member', content: "Hi, I'm Sara", name: 'Sara' },
        ],
      });
    });
    const rows: LiveRow[] = [];
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: () => {}, onRow: (r) => rows.push(r), onClosed: () => {} }, [10_000]);
    ch.open('c1');
    await vi.waitFor(() => expect(rows.map((r) => r.content)).toEqual(['Sara joined the chat', "Hi, I'm Sara"]));
    expect(reads).toBe(1);
    ch.close();
  });

  it('closes the channel when the mode returns to agent', async () => {
    vi.stubGlobal('fetch', async () => sse([['mode', { mode: 'agent' }]]));
    const modes: string[] = [];
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: (m) => modes.push(m), onRow: () => {}, onClosed: () => {} }, [1]);
    ch.open('c1');
    await vi.waitFor(() => expect(ch.isOpen).toBe(false));
    expect(modes).toEqual(['agent']);
  });

  it('does not draw a stream row twice', () => {
    const seen = new SeenRows();
    expect(seen.add('a')).toBe(true);
    expect(seen.add('a')).toBe(false);
  });

  it('stops retrying and reports it when the events stream is refused with a 404', async () => {
    let streams = 0;
    vi.stubGlobal('fetch', async () => {
      streams++;
      return json({ error: { message: 'gone', code: 'NOT_FOUND' } }, 404);
    });
    let closed = 0;
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: () => {}, onRow: () => {}, onClosed: () => closed++ }, [1]);
    ch.open('c1');
    await vi.waitFor(() => expect(closed).toBe(1));
    expect(ch.isOpen).toBe(false);
    expect(streams).toBe(1);
  });

  it('stops retrying when the refetch after a drop is refused with a 403', async () => {
    let refetches = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/events')) return sse([['mode', { mode: 'waiting' }]]);
      refetches++;
      return json({ error: { message: 'no', code: 'FORBIDDEN' } }, 403);
    });
    let closed = 0;
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: () => {}, onRow: () => {}, onClosed: () => closed++ }, [1]);
    ch.open('c1');
    await vi.waitFor(() => expect(closed).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(refetches).toBe(1);
    expect(ch.isOpen).toBe(false);
  });

  it('reconnects and refetches when a stream goes quiet without closing', async () => {
    // A proxy or a sleeping laptop can leave the socket open after the server is gone: no bytes,
    // no end. The server pings every 15 s, so silence past the quiet limit means a dead stream.
    let streams = 0;
    let refetches = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/events')) {
        streams++;
        if (streams === 1) return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
        return sse([['mode', { mode: 'agent' }]]);
      }
      refetches++;
      return json({ mode: 'waiting', member: null, messages: [] });
    });
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: () => {}, onRow: () => {}, onClosed: () => {} }, [1], 30);
    ch.open('c1');
    await vi.waitFor(() => expect(ch.isOpen).toBe(false));
    expect(streams).toBe(2);
    expect(refetches).toBe(1);
  });

  it('reads the conversation only after each stream confirmed its subscription', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/events')) {
        order.push('events');
        return order.filter((o) => o === 'events').length === 1 ? sse([['mode', { mode: 'waiting' }]]) : sse([['mode', { mode: 'agent' }]]);
      }
      order.push('conversation');
      return json({ mode: 'waiting', member: null, messages: [] });
    });
    const ch = new LiveChannel(api(), new SeenRows(), { onMode: () => {}, onRow: () => {}, onClosed: () => {} }, [1]);
    ch.open('c1');
    await vi.waitFor(() => expect(ch.isOpen).toBe(false));
    expect(order).toEqual(['events', 'conversation', 'events', 'conversation']);
  });
});
