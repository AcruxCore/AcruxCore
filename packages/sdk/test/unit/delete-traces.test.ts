import { describe, it, expect, vi, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';

type Call = { url: string; method?: string; body?: string };

function mock(status: number, json?: unknown): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body as string | undefined });
    return new Response(json === undefined ? null : JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  });
  return calls;
}
const hub = () => new acruxcore({ apiKey: 'k', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0 });

describe('trace deletion and userId', () => {
  afterEach(() => vi.restoreAllMocks());

  it('deleteTraces({ userId }) posts the userId and returns the count', async () => {
    const calls = mock(200, { deleted: 3 });
    expect(await hub().traces.deleteTraces({ userId: 'u' })).toBe(3);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('http://localhost:3000/api/v1/traces/delete');
    expect(JSON.parse(calls[0].body!)).toEqual({ userId: 'u' });
  });

  it('deleteTraces({ ids }) posts the ids', async () => {
    const calls = mock(200, { deleted: 2 });
    expect(await hub().traces.deleteTraces({ ids: ['a', 'b'] })).toBe(2);
    expect(JSON.parse(calls[0].body!)).toEqual({ ids: ['a', 'b'] });
  });

  it('deleteTraces rejects neither or both selectors', async () => {
    mock(200, { deleted: 0 });
    await expect(hub().traces.deleteTraces({} as never)).rejects.toThrow();
    await expect(hub().traces.deleteTraces({ ids: ['a'], userId: 'u' } as never)).rejects.toThrow();
  });

  it('deleteTrace sends DELETE /traces/:id and resolves on 204', async () => {
    const calls = mock(204);
    await expect(hub().traces.deleteTrace('t/1')).resolves.toBeUndefined();
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url).toBe('http://localhost:3000/api/v1/traces/t%2F1');
  });

  it('deleteTrace throws on 404', async () => {
    mock(404, { error: { message: 'nope' } });
    await expect(hub().traces.deleteTrace('x')).rejects.toThrow();
  });

  it('a report inside a step carries its userId onto the step trace', async () => {
    const calls = mock(200, { traceId: 't' });
    const h = hub();
    await h.traces.step('s', {}, async (step) => {
      await h.traces.ingest({ traceId: step.traceId, userId: 'u1', spans: [] }, { wait: false });
    });
    await h.traces.flush();
    const traces = calls.flatMap((c) => (JSON.parse(c.body!) as { traces: { userId?: string }[] }).traces);
    expect(traces.map((t) => t.userId)).toEqual(['u1']);
  });

  it('list sends the userId filter', async () => {
    const calls = mock(200, { data: [], total: 0, page: 1, limit: 20 });
    await hub().traces.list({ userId: 'u-1' });
    expect(new URL(calls[0].url).searchParams.get('userId')).toBe('u-1');
  });
});
