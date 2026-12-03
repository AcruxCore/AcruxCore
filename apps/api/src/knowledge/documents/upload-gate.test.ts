import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { signupTestUser, type TestAuthContext } from '../../test-utils';
import { shutdownSqlPool } from '../tables';
import { acquireSqlSlot } from '../tables/sql-slots';

const app = createApp();
let server: http.Server;
let port: number;

beforeAll(async () => {
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await shutdownSqlPool();
  await prisma.$disconnect();
});

const BOUNDARY = 'acx-upload-gate-test';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A whole multipart body carrying one CSV in the `files` field, split where the CSV starts. */
function multipart(filename: string, csv: string): { head: Buffer; rest: Buffer } {
  const head = Buffer.from(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: text/csv\r\n\r\n`,
  );
  return { head, rest: Buffer.from(`${csv}\r\n--${BOUNDARY}--\r\n`) };
}

type Held = {
  req: http.ClientRequest;
  /** Resolves with the status, headers and body once the server answers. */
  response: Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>;
  /** Sends the rest of the body. */
  finish: () => void;
};

const open: http.ClientRequest[] = [];

/**
 * Starts an upload and sends only its first part: the server sees a request whose body is still
 * streaming, as from a slow client, until {@link Held.finish} is called.
 */
function holdUpload(ctx: TestAuthContext, kbId: string, filename: string): Held {
  const { head, rest } = multipart(filename, `id,name\n1,${filename}\n`);
  const req = http.request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: `/api/v1/knowledge-bases/${kbId}/documents`,
    headers: {
      Cookie: ctx.cookie,
      'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
      'Content-Length': head.length + rest.length,
    },
  });
  open.push(req);
  const response = new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
  });
  response.catch(() => undefined); // an aborted held request rejects; the tests that abort ignore it
  req.write(head);
  return { req, response, finish: () => req.end(rest) };
}

afterEach(() => {
  for (const req of open.splice(0)) req.destroy();
  delete process.env.UPLOAD_MAX_IN_FLIGHT;
  delete process.env.SQL_MAX_CONCURRENCY;
});

/** A tables base of a new team, and that team's session. */
async function tablesBase(): Promise<{ ctx: TestAuthContext; kbId: string }> {
  const ctx = await signupTestUser(app);
  const kb = await request(app).post('/api/v1/knowledge-bases').set('Cookie', ctx.cookie).send({ kind: 'tables', name: `Gate ${Math.random()}` }).expect(201);
  return { ctx, kbId: kb.body.id as string };
}

/** The answer, or a marker when none arrives within `ms` (the server is still waiting on something). */
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, sleep(ms).then(() => 'no answer' as const)]);

describe('in-flight upload limit (issue #890)', () => {
  it('answers 503 UPLOAD_BUSY with Retry-After past UPLOAD_MAX_IN_FLIGHT, without reading the body, and frees the place exactly once', async () => {
    const ctx = await signupTestUser(app);
    const kb = await request(app).post('/api/v1/knowledge-bases').set('Cookie', ctx.cookie).send({ kind: 'tables', name: `Gate ${Math.random()}` }).expect(201);
    const kbId = kb.body.id as string;
    process.env.UPLOAD_MAX_IN_FLIGHT = '2';

    const first = holdUpload(ctx, kbId, 'first.csv');
    const second = holdUpload(ctx, kbId, 'second.csv');
    await sleep(400);

    // The third upload is refused while its own body is still unsent: the server never waited for it.
    const third = holdUpload(ctx, kbId, 'third.csv');
    const refused = await Promise.race([third.response, sleep(3000).then(() => ({ status: 'no answer within 3 s', headers: {} as http.IncomingHttpHeaders, body: '{}' }))]);
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('5');
    expect(JSON.parse(refused.body).error.code).toBe('UPLOAD_BUSY');

    // One held upload finishes: its place is free, and the next upload is served.
    first.finish();
    expect((await first.response).status).toBe(201);
    await request(app)
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .set('Cookie', ctx.cookie)
      .attach('files', Buffer.from('id\n1\n'), { filename: 'after-finish.csv', contentType: 'text/csv' })
      .expect(201);

    // A client that drops its connection mid-body frees its place too.
    second.req.destroy();
    await sleep(200);
    const again = [holdUpload(ctx, kbId, 'again-1.csv'), holdUpload(ctx, kbId, 'again-2.csv')];
    await sleep(400);
    // Each place was freed once, not twice: two held uploads fill the limit again.
    const over = await holdUpload(ctx, kbId, 'over.csv').response;
    expect(over.status).toBe(503);

    for (const h of again) h.finish();
    for (const h of again) expect((await h.response).status).toBe(201);
    const tables = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId }, select: { filename: true } });
    expect(tables.map((t) => t.filename).sort()).toEqual(['after-finish.csv', 'again-1.csv', 'again-2.csv', 'first.csv']);
  });

  it('keeps the place of an upload whose client left after sending it all, until the server is done with it', async () => {
    const { ctx, kbId } = await tablesBase();
    process.env.UPLOAD_MAX_IN_FLIGHT = '1';
    process.env.SQL_MAX_CONCURRENCY = '1';
    // Holding the only SQL slot keeps the server busy with upload A (its CSV waits to be inspected).
    let releaseSlot: (() => void) | undefined = await acquireSqlSlot('slot-holder', 1000);
    try {
      const a = holdUpload(ctx, kbId, 'a.csv');
      a.finish();
      await sleep(400);
      a.req.destroy(); // the whole body arrived; the client leaves while the server still works on it
      await sleep(200);

      // A's body is still in memory, so it still holds the only place.
      const b = holdUpload(ctx, kbId, 'b.csv');
      b.finish();
      const refused = await within(b.response, 1500);
      expect(refused === 'no answer' ? refused : refused.status).toBe(503);

      releaseSlot();
      releaseSlot = undefined;
      // A is stored although its client is gone, and then its place is free again, exactly once.
      for (let i = 0; i < 50 && (await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })) === 0; i++) await sleep(100);
      await sleep(200);
      const c = holdUpload(ctx, kbId, 'c.csv');
      c.finish();
      expect((await c.response).status).toBe(201);
      const held = holdUpload(ctx, kbId, 'held.csv');
      await sleep(400);
      const over = holdUpload(ctx, kbId, 'over.csv');
      over.finish();
      expect((await over.response).status).toBe(503);
      held.finish();
      expect((await held.response).status).toBe(201);
      const names = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId }, select: { filename: true } });
      expect(names.map((n) => n.filename).sort()).toEqual(['a.csv', 'c.csv', 'held.csv']);
    } finally {
      releaseSlot?.();
    }
  });

  it('treats a client that drops mid-upload as gone, not as an unhandled server error', async () => {
    const { ctx, kbId } = await tablesBase();
    const errors = jest.spyOn(console, 'error');
    try {
      const dropped = holdUpload(ctx, kbId, 'dropped.csv');
      await sleep(400);
      dropped.req.destroy();
      await sleep(400);
      expect(errors.mock.calls.filter((c) => String(c[0]).includes('[unhandled error]'))).toEqual([]);
      // Nothing was stored, and the place it held is free.
      process.env.UPLOAD_MAX_IN_FLIGHT = '1';
      const next = holdUpload(ctx, kbId, 'next.csv');
      next.finish();
      expect((await next.response).status).toBe(201);
      const names = await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId }, select: { filename: true } });
      expect(names.map((n) => n.filename)).toEqual(['next.csv']);
    } finally {
      errors.mockRestore();
    }
  });

  it('does not count a JSON (pasted text) request against the limit', async () => {
    const ctx = await signupTestUser(app);
    const kb = await request(app).post('/api/v1/knowledge-bases').set('Cookie', ctx.cookie).send({ kind: 'tables', name: `Gate ${Math.random()}` }).expect(201);
    process.env.UPLOAD_MAX_IN_FLIGHT = '1';
    const held = holdUpload(ctx, kb.body.id, 'held.csv');
    await sleep(400);
    // Pasted text is refused for its own reason (a tables base takes files), not UPLOAD_BUSY.
    const res = await request(app).post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).set('Cookie', ctx.cookie).send({ filename: 'a.txt', text: 'hello' });
    expect(res.body.error.code).not.toBe('UPLOAD_BUSY');
    held.finish();
    expect((await held.response).status).toBe(201);
  });
});
