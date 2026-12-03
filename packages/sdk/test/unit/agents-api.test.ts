import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';
import { acruxcoreError } from '../../src/error';
import type { AgentRunEvent } from '../../src/agents-api';

/**
 * Unit tests for `agents.run` / `agents.stream`: the request they send and how they read
 * the Server-Sent Events stream. The endpoint itself is tested against a real database
 * in `apps/api/src/agents/runs/agent-run-stream.test.ts`.
 */

const RUN = { id: 'run-1', agentId: 'ag-1', status: 'succeeded', output: '30 days.', conversationId: 'c-1', traceId: 't-1', steps: [] };

/** A streaming response whose body arrives in the given raw chunks (split anywhere). */
function sse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

describe('agents', () => {
  let hub: acruxcore;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stream() posts with stream: true and yields every event, skipping heartbeats, across split chunks', async () => {
    const text =
      frame('run.started', { type: 'run.started', runId: 'run-1', traceId: 't-1', conversationId: 'c-1' }) +
      ': ping\n\n' +
      frame('step.llm', { type: 'step.llm', step: 1, content: null, toolCalls: [{ name: 'search_docs', arguments: '{}' }] }) +
      frame('run.completed', { type: 'run.completed', run: RUN });
    vi.mocked(fetch).mockResolvedValueOnce(sse([text.slice(0, 17), text.slice(17, 90), text.slice(90)]));

    const events: AgentRunEvent[] = [];
    for await (const e of hub.agents.stream('Support bot', { message: 'Refunds?', newConversation: true })) events.push(e);

    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('http://localhost:3000/api/v1/agents/Support%20bot/runs');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ message: 'Refunds?', newConversation: true, stream: true });
    expect(events.map((e) => e.type)).toEqual(['run.started', 'step.llm', 'run.completed']);
  });

  it('run() returns the finished run, and a failed run rather than throwing', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(sse([frame('run.started', { type: 'run.started', runId: 'run-1' }), frame('run.completed', { type: 'run.completed', run: RUN })]));
    expect(await hub.agents.run('ag-1', { message: 'hi', variables: { tone: 'calm' }, conversationId: 'c-1' })).toEqual(RUN);
    expect(JSON.parse((vi.mocked(fetch).mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
      message: 'hi',
      variables: { tone: 'calm' },
      conversationId: 'c-1',
      stream: true,
    });

    const failed = { ...RUN, status: 'failed', error: { code: 'AGENT_RUN_TIMEOUT', message: 'too slow' } };
    vi.mocked(fetch).mockResolvedValueOnce(sse([frame('run.failed', { type: 'run.failed', run: failed, error: failed.error })]));
    expect(await hub.runAgent('ag-1', { message: 'hi' })).toEqual(failed);
  });

  it('throws the API error for a run refused before it starts', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'AGENT_CLIENT_TOOL_UNSUPPORTED', message: 'open_modal runs in your own code' } }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const err = await hub.agents.run('ag-1', { message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect(err).toMatchObject({ statusCode: 422, body: { error: { code: 'AGENT_CLIENT_TOOL_UNSUPPORTED' } } });
  });

  it('throws when the stream ends before the run does', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(sse([frame('run.started', { type: 'run.started', runId: 'run-1' })]));
    const err = await hub.agents.run('ag-1', { message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect((err as acruxcoreError).message).toMatch(/run-1/);
  });

  it('reports STREAM_ENDED, not a JSON error, when the connection is cut inside a frame', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      sse([frame('run.started', { type: 'run.started', runId: 'run-1' }), 'event: step.llm\ndata: {"type":"step.l']),
    );
    const err = await hub.agents.run('ag-1', { message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect((err as acruxcoreError).code).toBe('STREAM_ENDED');
    expect((err as acruxcoreError).message).toMatch(/run-1/);
  });

  it('splits frames whose CRLF line ends are cut between two reads', async () => {
    const crlf = (event: string, data: unknown) => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
    const started = crlf('run.started', { type: 'run.started', runId: 'run-1' });
    const done = crlf('run.completed', { type: 'run.completed', run: RUN });
    vi.mocked(fetch).mockResolvedValueOnce(sse([started.slice(0, -1), started.slice(-1) + done]));
    const events: AgentRunEvent[] = [];
    for await (const e of hub.agents.stream('ag-1', { message: 'hi' })) events.push(e);
    expect(events.map((e) => e.type)).toEqual(['run.started', 'run.completed']);
  });
});

