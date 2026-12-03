import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AcruxCoreClient } from '../../src/client';
import { ALL_TOOLSETS, type McpServerConfig } from '../../src/config';
import { AcruxCoreApiError } from '../../src/errors';
import { ALL_TOOLS } from '../../src/toolsets';

/**
 * How `run_agent` ends when the run does not finish cleanly: the server's fallback
 * `run.failed` frame (no `run`, sent when the runner fails after the stream opened) and a
 * connection cut mid-stream. A local HTTP server plays the API over a real socket, since
 * neither case can be produced on demand by the real one.
 */

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const servers: http.Server[] = [];

async function serve(handle: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

async function runAgent(baseUrl: string): Promise<unknown> {
  const config: McpServerConfig = {
    baseUrl,
    apiKey: 'acx_sk_test',
    toolsets: [...ALL_TOOLSETS],
    readOnly: false,
    promptAlias: 'production',
    maxTextBytes: 40_000,
    timeoutMs: 5_000,
  };
  const tool = ALL_TOOLS.find((t) => t.name === 'run_agent')!;
  return tool.handler({ agent: 'ag-1', message: 'hi' }, { client: new AcruxCoreClient({ baseUrl, apiKey: config.apiKey }), config }).then(
    (r) => r,
    (e: unknown) => e,
  );
}

describe('run_agent when the run does not finish cleanly', () => {
  it('reports the server error and the run id from a run.failed frame that carries no run', async () => {
    const baseUrl = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame('run.started', { type: 'run.started', runId: 'run-7', traceId: 't-7', conversationId: null }));
      res.end(frame('run.failed', { type: 'run.failed', error: { code: 'INTERNAL_ERROR', message: 'could not save the run' } }));
    });
    const err = await runAgent(baseUrl);
    expect(err).toBeInstanceOf(AcruxCoreApiError);
    expect((err as AcruxCoreApiError).code).toBe('INTERNAL_ERROR');
    expect((err as AcruxCoreApiError).message).toMatch(/could not save the run/);
    expect((err as AcruxCoreApiError).message).toMatch(/run-7.*get_agent_run/);
  });

  it('reports STREAM_ENDED with the run id when the connection is cut mid-stream', async () => {
    const baseUrl = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame('run.started', { type: 'run.started', runId: 'run-8', traceId: 't-8', conversationId: null }));
      setTimeout(() => res.socket?.destroy(), 30);
    });
    const err = await runAgent(baseUrl);
    expect(err).toBeInstanceOf(AcruxCoreApiError);
    expect((err as AcruxCoreApiError).code).toBe('STREAM_ENDED');
    expect((err as AcruxCoreApiError).message).toMatch(/run-8.*get_agent_run/);
  });
});
