import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';
import { acruxcoreError } from '../../src/error';

/**
 * `uploadFiles` behind the shipped web nginx, which caps every `/api/` body at 11 MB
 * (`client_max_body_size 11m` in apps/web/nginx.conf) and answers a bigger one with an
 * HTML 413. A local HTTP server plays that proxy: it reads the whole multipart body and
 * either refuses it the way nginx does or stores one document per file part.
 */

const PROXY_LIMIT = 11 * 1024 * 1024;
const MB = 1024 * 1024;
const NGINX_413 = '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n<center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); })));
});

/** Starts the stand-in proxy + API; `sizes` records each request's body size. */
async function proxy(sizes: number[]): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      sizes.push(body.length);
      if (body.length > PROXY_LIMIT) {
        res.writeHead(413, { 'content-type': 'text/html' });
        res.end(NGINX_413);
        return;
      }
      const names = [...body.toString('latin1').matchAll(/name="files"; filename="([^"]+)"/g)].map((m) => m[1]);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: names.map((filename, i) => ({ id: `${filename}-${i}`, filename, status: 'pending' })) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
}

const file = (filename: string, bytes: number) => ({ filename, data: new Uint8Array(bytes).fill(65), contentType: 'text/plain' });

describe('uploadFiles behind a proxy body limit', () => {
  it('uploads three 5 MB files in requests that each fit, and returns every document in order', async () => {
    const sizes: number[] = [];
    const hub = new acruxcore({ apiKey: 'test-key', baseUrl: await proxy(sizes), maxRetries: 0, retryInterval: 1 });
    const docs = await hub.knowledgeBases.uploadFiles('kb-1', [file('a.txt', 5 * MB), file('b.txt', 5 * MB), file('c.txt', 5 * MB)]);
    expect(docs.map((d) => d.filename)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(sizes.length).toBeGreaterThan(1);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(PROXY_LIMIT);
  });

  it('sends a 10 MB file on its own', async () => {
    const sizes: number[] = [];
    const hub = new acruxcore({ apiKey: 'test-key', baseUrl: await proxy(sizes), maxRetries: 0, retryInterval: 1 });
    const docs = await hub.knowledgeBases.uploadFiles('kb-1', [file('small.txt', 10), file('big.txt', 10 * MB), file('tail.txt', 10)]);
    expect(docs.map((d) => d.filename)).toEqual(['small.txt', 'big.txt', 'tail.txt']);
    expect(sizes).toHaveLength(3);
  });

  it("explains a proxy's HTML 413 instead of reporting a bare status", async () => {
    const hub = new acruxcore({ apiKey: 'test-key', baseUrl: await proxy([]), maxRetries: 0, retryInterval: 1 });
    const err = await hub.knowledgeBases.uploadFiles('kb-1', [file('huge.txt', 12 * MB)]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect(err).toMatchObject({ code: 'API_ERROR', statusCode: 413 });
    expect((err as acruxcoreError).message).toMatch(/too large/i);
  });
});
