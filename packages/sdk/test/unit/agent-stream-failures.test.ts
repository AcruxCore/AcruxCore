import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';
import { acruxcoreError } from '../../src/error';

/**
 * How `agents.run` / `agents.stream` end when the run does not finish cleanly: the
 * server's fallback `run.failed` frame (sent with no `run` when the runner throws after
 * the stream opened), a connection cut mid-stream, and a caller that stops reading early.
 * Each case talks to a local HTTP server over a real socket, so fetch's own transport
 * errors are the ones under test.
 */

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Starts a server whose every request is answered by `handle`; closes it after the test. */
async function serve(handle: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}
const servers: http.Server[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

const hubAt = (baseUrl: string) => new acruxcore({ apiKey: 'test-key', baseUrl, maxRetries: 0, retryInterval: 1 });

describe('agent runs that do not finish cleanly', () => {
  it('run() throws the server error from a run.failed frame that carries no run', async () => {
    const baseUrl = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame('run.started', { type: 'run.started', runId: 'run-7', traceId: 't-7', conversationId: null }));
      res.end(frame('run.failed', { type: 'run.failed', error: { code: 'INTERNAL_ERROR', message: 'could not save the run' } }));
    });
    const err = await hubAt(baseUrl).runAgent('ag-1', { message: 'hi' }).then(
      (run) => run,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(acruxcoreError);
    expect((err as acruxcoreError).code).toBe('API_ERROR');
    expect((err as acruxcoreError).message).toMatch(/could not save the run/);
    expect((err as acruxcoreError).message).toMatch(/run-7/);
    expect((err as acruxcoreError).body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'could not save the run' } });
  });

  it('run() throws STREAM_ENDED naming the run when the connection is cut mid-stream', async () => {
    const baseUrl = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame('run.started', { type: 'run.started', runId: 'run-8', traceId: 't-8', conversationId: null }));
      setTimeout(() => res.socket?.destroy(), 30);
    });
    const err = await hubAt(baseUrl).agents.run('ag-1', { message: 'hi' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect((err as acruxcoreError).code).toBe('STREAM_ENDED');
    expect((err as acruxcoreError).message).toMatch(/run-8/);
  });

  it('stream() throws STREAM_ENDED, not a raw TypeError, when the connection is cut', async () => {
    const baseUrl = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame('run.started', { type: 'run.started', runId: 'run-9', traceId: 't-9', conversationId: null }));
      setTimeout(() => res.socket?.destroy(), 30);
    });
    const seen: string[] = [];
    const err = await (async () => {
      for await (const e of hubAt(baseUrl).agents.stream('ag-1', { message: 'hi' })) seen.push(e.type);
    })().catch((e: unknown) => e);
    expect(seen).toEqual(['run.started']);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect((err as acruxcoreError).code).toBe('STREAM_ENDED');
  });

  it('stream() cancels the response body when the caller stops reading early', async () => {
    let cancelled = false;
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(frame('run.started', { type: 'run.started', runId: 'run-1' })));
        // Left open: the run is still going when the caller walks away.
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })));
    const hub = hubAt('http://localhost:3000/api/v1');
    for await (const e of hub.agents.stream('ag-1', { message: 'hi' })) {
      expect(e.type).toBe('run.started');
      break;
    }
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
  });
});
