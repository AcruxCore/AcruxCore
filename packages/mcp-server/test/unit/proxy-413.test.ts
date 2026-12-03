import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AcruxCoreClient } from '../../src/client';
import { AcruxCoreApiError } from '../../src/errors';

/**
 * A proxy in front of the API (the shipped nginx caps bodies at 11 MB, and a self-hosted
 * one may cap lower) refuses a big upload with an HTML 413 that is not the API's JSON. A
 * local HTTP server plays that proxy.
 */

const NGINX_413 = '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n<center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

describe("a proxy's HTML 413", () => {
  it('becomes PAYLOAD_TOO_LARGE with a plain message, not the HTML page', async () => {
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(413, { 'content-type': 'text/html' });
        res.end(NGINX_413);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const client = new AcruxCoreClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, apiKey: 'acx_sk_test' });

    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(1024)]), 'manual.pdf');
    const err = await client.post('/knowledge-bases/kb-1/documents', form).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AcruxCoreApiError);
    expect(err).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect((err as AcruxCoreApiError).message).not.toMatch(/<html>/);
    expect((err as AcruxCoreApiError).message).toMatch(/too large/i);
  });
});
