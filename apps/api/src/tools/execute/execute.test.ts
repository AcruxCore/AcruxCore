import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { allowLoopbackForTests, resetSsrfAllowlist } from './safe-fetch';
import { signupTestUserWithApiKey } from '../../test-utils';

const app = createApp();
let server: http.Server;
let baseUrl: string;
/**
 * Every request line the upstream actually received, newest last.
 *
 * A guard that refuses a request and a guard that merely rewrites it look identical
 * from the response alone, so "the call never left the building" has to be asserted
 * against the server, not against the result body.
 */
const reached: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    reached.push(req.url ?? '');
    let bodyRaw = '';
    req.on('data', (c) => (bodyRaw += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      // Routes that exist only for the issue-#452 failure-classification tests. Every
      // other path keeps the original always-200 behaviour the older tests rely on.
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/down') {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: 'service unavailable' }));
        return;
      }
      if (path === '/soft-error') {
        // The case only the tool's owner can judge: a perfectly successful HTTP request
        // whose body says the call failed.
        res.end(JSON.stringify({ error: 'location not found', code: 'NO_SUCH_CITY' }));
        return;
      }
      if (path === '/wrong-shape') {
        res.end(JSON.stringify({ tempC: 'quite warm' }));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          received: bodyRaw ? JSON.parse(bodyRaw) : null,
          header: req.headers['x-api-key'] ?? null,
          // Reflect the parsed query string back so tests can assert what actually
          // reached the wire (used by the {{arg.NAME}} templating tests).
          query: Object.fromEntries(new URL(req.url ?? '/', 'http://localhost').searchParams),
          // The raw request line, so a test can assert which path an argument
          // actually steered the call to.
          path: req.url ?? '',
          data: { tempC: 18 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  allowLoopbackForTests(); // in-process test-only seam; production never opens it
});
afterAll(async () => {
  resetSsrfAllowlist();
  await new Promise<void>((r) => server.close(() => r()));
  await prisma.$disconnect();
});

beforeEach(async () => {
  await prisma.$executeRaw`TRUNCATE TABLE secrets, span_payloads, spans, traces, tool_aliases, tool_versions, tools, api_keys, team_members, teams, users RESTART IDENTITY CASCADE`;
});

// NOTE on transform strings below: `compileTransform`/`evaluateTransform` (Task 3,
// apps/api/src/tools/execute/js-transform.ts) require a full `function transform(input) { ... }`
// declaration — the wrapper appends a bare `transform(input);` call after the supplied source, it
// does not treat the source as an expression body. requestTransform receives the raw tool
// `arguments` object as `input`; responseTransform receives `{ status, headers, body }` as `input`.

describe('POST /tools/:id/execute', () => {
  it('applies request+response transforms and returns the transformed result', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'get_weather' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        executor: {
          type: 'http',
          url: `${baseUrl}/weather`,
          method: 'POST',
          requestTransform: 'function transform(input) { return { q: input.city }; }', // body = { q: <city> }
          responseTransform: 'function transform(input) { return input.body.received; }',
        },
      })
      .expect(201);
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);
    expect(res.body.result).toEqual({ q: 'Paris' }); // server echoed the transformed body back under received
    expect(res.body.toolVersionId).toBeDefined();

    // Assert the `tool` span was actually recorded (attributes.transformApplied = true,
    // since both requestTransform and responseTransform ran on this call).
    const span = await prisma.span.findFirst({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span).not.toBeNull();
    expect(span?.status).toBe('ok');
    expect(span?.attributes).toMatchObject({
      toolVersionId: res.body.toolVersionId,
      executorType: 'http',
      transformApplied: true,
    });
    const payload = await prisma.spanPayload.findFirst({ where: { spanId: span!.id } });
    expect(payload?.output).toEqual({ q: 'Paris' });
  });

  it('injects a named secret into a header after the request transform', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    await request(app)
      .post('/api/v1/secrets')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'WKEY', value: 'super-secret-9999' })
      .expect(201);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'wx' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object' },
        executor: {
          type: 'http',
          url: `${baseUrl}/w`,
          method: 'GET',
          headers: [{ name: 'X-Api-Key', value: '{{secret.WKEY}}' }],
          responseTransform: 'function transform(input) { return input.body.header; }',
        },
      })
      .expect(201);
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: {} })
      .expect(200);
    expect(res.body.result).toBe('super-secret-9999'); // server saw the decrypted header
  });

  // ── {{arg.NAME}} templating: a model-supplied argument flows into a GET query param ──
  // This is the common case a plain HTTP GET tool needs (e.g. a weather API's ?q=<city>).
  // Without arg templating the query value is a fixed string; here `{{arg.q}}` must be
  // replaced by the caller's argument so the same tool version serves any city.
  it('substitutes a {{arg.NAME}} reference in a query param with the caller argument', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'weather_q' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        executor: {
          type: 'http',
          url: `${baseUrl}/current`,
          method: 'GET',
          query: [{ name: 'q', value: '{{arg.q}}' }],
          responseTransform: 'function transform(input) { return input.body.query; }',
        },
      })
      .expect(201);

    const paris = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { q: 'Paris' } })
      .expect(200);
    expect(paris.body.result).toEqual({ q: 'Paris' }); // dynamic: the arg reached the wire

    // Same immutable version, different argument → different request.
    const tokyo = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { q: 'Tokyo' } })
      .expect(200);
    expect(tokyo.body.result).toEqual({ q: 'Tokyo' });
  });

  // ── Security: secrets resolve BEFORE args, so a model-controlled argument value can
  // never be re-interpreted as a {{secret.NAME}} reference and exfiltrate a team secret. ──
  it('does not resolve a {{secret.NAME}} reference that arrives via a caller argument', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    await request(app)
      .post('/api/v1/secrets')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'WKEY', value: 'super-secret-9999' })
      .expect(201);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'inject_guard' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        executor: {
          type: 'http',
          url: `${baseUrl}/current`,
          method: 'GET',
          query: [{ name: 'q', value: '{{arg.q}}' }],
          responseTransform: 'function transform(input) { return input.body.query; }',
        },
      })
      .expect(201);
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { q: '{{secret.WKEY}}' } })
      .expect(200);
    // The literal placeholder text is sent — the secret is NOT interpolated.
    expect(res.body.result).toEqual({ q: '{{secret.WKEY}}' });
  });

  // ── Security: an argument is a VALUE, not a piece of URL syntax. A model that
  // returns "../../admin" or "1?role=admin" must not be able to move the call off
  // the path the tool's author pinned, because the author's credentials ride along. ──
  it('an argument cannot escape its path segment in the executor URL', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'path_guard' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        executor: {
          type: 'http',
          url: `${baseUrl}/v1/public/{{arg.id}}`,
          method: 'GET',
          responseTransform: 'function transform(input) { return input.body.path; }',
        },
      })
      .expect(201);

    const beforeSlashes = reached.length;
    const escaped = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '../../internal/admin' } })
      .expect(200);
    // Refused, not merely encoded. Encoding the slashes keeps OUR request line inside
    // the author's prefix, but what a `%2F` means is the upstream's decision: against a
    // real public echo, the server reported receiving `/v1/public/../../internal/admin`,
    // having decoded the escapes itself before routing. A guarantee that depends on
    // every upstream's normalisation settings is not a guarantee.
    expect(reached.slice(beforeSlashes)).toEqual([]);
    expect(escaped.body.error).toMatchObject({ type: 'transport' });

    // A BARE `..` needs no slash of its own: `encodeURIComponent` leaves a dot untouched
    // and `new URL()` resolves the dot-segment away before the request is even built.
    const before = reached.length;
    const dots = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '..' } })
      .expect(200);
    // Refused, not rewritten: the upstream never saw a request at all, so the tool's
    // secret headers were never put on the wire.
    expect(reached.slice(before)).toEqual([]);
    expect(dots.body.result).toBeNull();
    // `transport` is the closed-vocabulary type — no request was made. The span carries
    // the precise `unsafe_url_argument` slug in its `errorCode` attribute.
    expect(dots.body.error).toMatchObject({ type: 'transport' });
    // The model is told which argument to fix, so its next attempt can succeed.
    expect(dots.body.error.message).toContain("'id'");

    // A lone `.` is a dot-segment too.
    const dot = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '.' } })
      .expect(200);
    expect(dot.body.error).toMatchObject({ type: 'transport' });

    // A single dot between other characters is neither a dot-segment nor a traversal,
    // so ordinary values still reach the upstream byte-for-byte.
    for (const ok of ['report.pdf', '1.2.3', 'user@example.com']) {
      const dotted = await request(app)
        .post(`/api/v1/tools/${t.body.id}/execute`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ arguments: { id: ok } })
        .expect(200);
      expect(dotted.body.result).toBe(`/v1/public/${encodeURIComponent(ok)}`);
    }

    const query = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '1?role=admin' } })
      .expect(200);
    // An argument may not smuggle in a query parameter the author never declared.
    expect(query.body.result).not.toContain('role=admin');
  });

  it('an argument in the MIDDLE of a path cannot delete the segment above it', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'path_guard_mid' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        executor: {
          type: 'http',
          // The common shape: a resource id sitting between two segments the author owns.
          url: `${baseUrl}/v1/orders/{{arg.id}}/items`,
          method: 'GET',
          responseTransform: 'function transform(input) { return input.body.path; }',
        },
      })
      .expect(201);

    const before = reached.length;
    const escaped = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '..' } })
      .expect(200);
    // `/v1/orders/../items` normalises to `/v1/items` — a different collection, reached
    // with the order API's credentials. Nothing may reach the upstream at all.
    expect(reached.slice(before)).toEqual([]);
    expect(escaped.body.error).toMatchObject({ type: 'transport' });
    expect(escaped.body.error.message).toContain("'..'");
  });

  it('still substitutes an ordinary argument into the URL path unchanged', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'path_ok' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        executor: {
          type: 'http',
          url: `${baseUrl}/v1/movie/{{arg.id}}`,
          method: 'GET',
          responseTransform: 'function transform(input) { return input.body.path; }',
        },
      })
      .expect(201);

    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { id: '603692' } })
      .expect(200);
    expect(res.body.result).toBe('/v1/movie/603692');
  });

  it('422s a client-type tool (nothing to execute)', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'c' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ parametersSchema: { type: 'object' }, executor: { type: 'client' } })
      .expect(201);
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: {} })
      .expect(422);
    expect(res.body.error?.code).toBe('NOT_EXECUTABLE');
  });

  it('400s when arguments fail the parametersSchema', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'req' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        executor: { type: 'http', url: `${baseUrl}/w`, method: 'GET' },
      })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: {} })
      .expect(400);
  });

  it('rejects arguments that violate the declared types, enum and bounds (issue #506)', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'search' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            q: { type: 'string', maxLength: 20 },
            limit: { type: 'integer', minimum: 1, maximum: 10 },
            sort: { type: 'string', enum: ['asc', 'desc'] },
          },
          required: ['q'],
        },
        executor: {
          type: 'http',
          url: `${baseUrl}/search`,
          method: 'GET',
          query: [
            { name: 'q', value: '{{arg.q}}' },
            { name: 'limit', value: '{{arg.limit}}' },
            { name: 'sort', value: '{{arg.sort}}' },
          ],
        },
      })
      .expect(201);

    const execute = (args: Record<string, unknown>) =>
      request(app)
        .post(`/api/v1/tools/${t.body.id}/execute`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ arguments: args });

    // Arguments the author's schema allows still go through untouched.
    const ok = await execute({ q: 'ok', limit: 3, sort: 'asc' }).expect(200);
    expect(ok.body.result.query).toEqual({ q: 'ok', limit: '3', sort: 'asc' });

    // Each violation on its own, so a passing test cannot hide behind another. These
    // are RECORDED tool failures, not 400s: they are the mistakes a model actually
    // makes, and throwing would end the caller's whole agent loop (neither SDK wraps
    // `tools.execute` in a try/catch) and write no tool span at all. A missing
    // `required` argument is the one case that still throws — see the next test.
    const before = reached.length;

    const wrongType = await execute({ q: 'ok', limit: 'lots' }).expect(200);
    expect(wrongType.body.error).toMatchObject({ type: 'transport' });
    expect(wrongType.body.error.message).toMatch(/limit/);

    const outOfEnum = await execute({ q: 'ok', sort: 'DROP TABLE' }).expect(200);
    expect(outOfEnum.body.error.message).toMatch(/asc/);

    const overMax = await execute({ q: 'ok', limit: 100000 }).expect(200);
    expect(overMax.body.error.message).toMatch(/limit/);

    const tooLong = await execute({ q: 'x'.repeat(100) }).expect(200);
    expect(tooLong.body.error.message).toMatch(/q/);

    const undeclared = await execute({ q: 'ok', undeclared: 'x' }).expect(200);
    expect(undeclared.body.error.message).toMatch(/undeclared/);

    // Refused, not forwarded: none of the five reached the upstream.
    expect(reached.slice(before)).toEqual([]);

    // Each one is on the trace as a failed tool span, so the run does not simply go
    // quiet after the model asked for a tool.
    const spans = await prisma.span.findMany({
      where: { kind: 'tool', status: 'error' },
      select: { attributes: true },
    });
    expect(spans.length).toBeGreaterThanOrEqual(5);
    expect(spans.some((sp) => (sp.attributes as Record<string, unknown>)['errorCode'] === 'invalid_arguments')).toBe(true);
  });

  it('leaves a schema that declares no constraints permissive (issue #506)', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'loose' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: {} },
        executor: { type: 'http', url: `${baseUrl}/loose`, method: 'GET', query: [{ name: 'anything', value: '{{arg.anything}}' }] },
      })
      .expect(201);

    // No `additionalProperties: false`, no declared property — nothing to violate.
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { anything: 'goes' } })
      .expect(200);
    expect(res.body.result.query).toEqual({ anything: 'goes' });
  });

  // ── Required correction 1: String.replace footgun with `$` in a secret value ──
  it('injects a secret value containing "$" literally, not as a replace() pattern', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    // `$&` inside a replacement STRING means "the whole match" to String.replace — if the
    // secret's plaintext were (incorrectly) passed as replace()'s 2nd arg directly, the
    // upstream server would see the placeholder text back (or a mangled value), not the
    // literal secret. A correct implementation uses a replacer FUNCTION, whose return value
    // is always inserted literally.
    const secretValue = 'sk-abc$def$&ghi$$jkl';
    await request(app)
      .post('/api/v1/secrets')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'DOLLARKEY', value: secretValue })
      .expect(201);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'dollar_tool' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object' },
        executor: {
          type: 'http',
          url: `${baseUrl}/w`,
          method: 'GET',
          headers: [{ name: 'X-Api-Key', value: '{{secret.DOLLARKEY}}' }],
          responseTransform: 'function transform(input) { return input.body.header; }',
        },
      })
      .expect(201);
    const res = await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: {} })
      .expect(200);
    expect(res.body.result).toBe(secretValue); // the exact literal value, `$` sequences untouched
  });

  // ── Required correction 2: async-timeout-evasion regression for the JS sandbox ──
  it(
    'fails cleanly and quickly when a transform returns a never-settling Promise (does not hang the request)',
    async () => {
      const { apiKey } = await signupTestUserWithApiKey(app);
      const t = await request(app)
        .post('/api/v1/tools')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ name: 'hangs' })
        .expect(201);
      await request(app)
        .post(`/api/v1/tools/${t.body.id}/versions`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({
          parametersSchema: { type: 'object' },
          executor: {
            type: 'http',
            url: `${baseUrl}/w`,
            method: 'GET',
            // A requestTransform whose transform() returns a Promise that never settles.
            // If evaluateTransform's timeout only bounds synchronous loops (Task 3's
            // known-untested gap), this call could hang indefinitely instead of failing.
            requestTransform: 'function transform(input) { return new Promise(() => {}); }',
          },
        })
        .expect(201);

      const start = Date.now();
      const res = await request(app)
        .post(`/api/v1/tools/${t.body.id}/execute`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ arguments: {} });
      const elapsedMs = Date.now() - start;

      // Must fail (not 2xx) and must return well within the Jest test timeout budget below.
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(elapsedMs).toBeLessThan(8000);
    },
    10000,
  );

  // ── Task 5 gap 1: SSRF guard must actually reject execution end-to-end, not just in
  // safe-fetch's own unit tests. 169.254.169.254 (cloud metadata) is never in the
  // loopback allowlist, so no test seam is involved — this is the real `isBlockedIp` path.
  //
  // TC4 final review Finding 2 added a commit-time SSRF pre-check (versions.test.ts),
  // so `POST /tools/:id/versions` now rejects this URL outright and this test can no
  // longer reach execute-time by going through the commit endpoint. The row is seeded
  // directly via prisma instead, bypassing ToolVersionsService — this faithfully models
  // the scenario the commit-time check is defense-in-depth *for*: a version that was
  // fine when committed but whose target became unsafe by execute time (e.g. a DNS
  // rebind), which the execute-time guard must still catch on its own.
  it('rejects execution against a private/metadata URL (SSRF) even for a version that bypassed the commit-time pre-check', async () => {
    const { apiKey, userId } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'ssrf' })
      .expect(201);
    // Seeded with the same defaults Zod's HttpExecutorSchema would apply via the commit
    // endpoint (headers/query/argMapping: []) — bypassing the endpoint skips that parsing.
    await prisma.toolVersion.create({
      data: {
        toolId: t.body.id,
        versionNumber: 1,
        parametersSchema: { type: 'object' },
        executor: {
          type: 'http',
          url: 'http://169.254.169.254/latest/meta-data/',
          method: 'GET',
          headers: [],
          query: [],
          argMapping: [],
        },
        createdBy: userId,
      },
    });
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: {}, versionNumber: 1 })
      .expect(400);
  });

  // ── Task 5 gap 2: secret delete-block must be proven with a genuine committed tool
  // version referencing the secret (isReferenced hit), not just Task 1's unit coverage.
  it('blocks deleting a secret referenced by a committed tool version (409)', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const { body: secret } = await request(app)
      .post('/api/v1/secrets')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'REFD', value: 'aaaa0000' })
      .expect(201);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'usesecret' })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object' },
        executor: {
          type: 'http',
          url: `${baseUrl}/w`,
          method: 'GET',
          headers: [{ name: 'X-K', value: '{{secret.REFD}}' }],
        },
      })
      .expect(201);
    await request(app)
      .delete(`/api/v1/secrets/${secret.id}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(409);
  });
});

describe('POST /tools/:id/execute — traceContext', () => {
  /** Create a tool whose v1 http executor GETs the local test server. */
  async function createHttpTool(apiKey: string, name = 'get_weather'): Promise<string> {
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        executor: { type: 'http', url: `${baseUrl}/weather`, method: 'GET' },
      })
      .expect(201);
    return t.body.id;
  }

  it('creates the caller-supplied trace id when no such trace exists yet', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await createHttpTool(apiKey);

    // An agent loop mints one trace id up front. Before this fix the id was
    // dropped and the span was filed under a fresh `tool:get_weather` trace,
    // orphaning it from the run it belonged to.
    const traceId = '7c2f1b90-5d43-4c1e-9a77-1b0e3d5f6a21';
    await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' }, traceContext: { traceId } })
      .expect(200);

    const traces = await prisma.trace.findMany();
    expect(traces).toHaveLength(1);
    expect(traces[0].id).toBe(traceId);

    const span = await prisma.span.findFirst({ where: { kind: 'tool' } });
    expect(span?.traceId).toBe(traceId);
  });

  it("a step's root report renames the tool:<name> trace the tool call opened (issue #791)", async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await createHttpTool(apiKey);
    const traceId = '9b3e2c11-6a54-4d2f-8b88-2c1f4e6a7b32';

    // Inside `traces.step('support-agent')`, a server-recorded tool call reaches the
    // server first and opens the trace under its fallback name.
    await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' }, traceContext: { traceId, parentSpanId: 'step-1' } })
      .expect(200);
    expect((await prisma.trace.findUniqueOrThrow({ where: { id: traceId } })).name).toBe('tool:get_weather');

    await request(app)
      .post('/api/v1/traces')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        traces: [
          {
            traceId,
            name: 'support-agent',
            spans: [
              {
                spanId: 'step-1',
                name: 'support-agent',
                kind: 'agent',
                startTime: new Date(Date.now() - 2000).toISOString(),
                endTime: new Date().toISOString(),
              },
            ],
          },
        ],
      })
      .expect(200);
    expect((await prisma.trace.findUniqueOrThrow({ where: { id: traceId } })).name).toBe('support-agent');
  });

  it('appends to an existing trace of the same team, keeping the supplied parent span', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await createHttpTool(apiKey);

    // Seed a trace with one span, the way a gateway completion would.
    const seeded = await request(app)
      .post('/api/v1/traces')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        traces: [
          {
            name: 'weather-tool-agent',
            spans: [
              {
                spanId: 'llm-1',
                name: 'gpt-4o-mini',
                kind: 'llm',
                startTime: '2026-07-27T10:00:00Z',
                endTime: '2026-07-27T10:00:01Z',
              },
            ],
          },
        ],
      })
      .expect(200);
    const traceId = seeded.body.traceIds[0];

    await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' }, traceContext: { traceId, parentSpanId: 'llm-1' } })
      .expect(200);

    expect(await prisma.trace.count()).toBe(1);
    const span = await prisma.span.findFirst({ where: { kind: 'tool' } });
    expect(span?.traceId).toBe(traceId);
    expect(span?.parentSpanRef).toBe('llm-1');
  });

  it('writes no span payload when the team turned payload capture off', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await createHttpTool(apiKey);
    await request(app).put('/api/v1/traces/settings').set('Authorization', `Bearer ${apiKey}`).send({ capturePayloads: false }).expect(200);

    await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    // The span itself is still recorded; only its arguments and the upstream answer are not.
    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool' } });
    expect(await prisma.spanPayload.count({ where: { spanId: span.id } })).toBe(0);
  });

  it("never appends to another team's trace — falls back to a fresh one", async () => {
    const teamA = await signupTestUserWithApiKey(app);
    const teamB = await signupTestUserWithApiKey(app);
    const toolId = await createHttpTool(teamB.apiKey, 'get_weather_b');

    const seeded = await request(app)
      .post('/api/v1/traces')
      .set('Authorization', `Bearer ${teamA.apiKey}`)
      .send({
        traces: [
          {
            name: 'team-a-run',
            spans: [
              {
                spanId: 's1',
                name: 'x',
                kind: 'llm',
                startTime: '2026-07-27T10:00:00Z',
                endTime: '2026-07-27T10:00:01Z',
              },
            ],
          },
        ],
      })
      .expect(200);
    const teamATraceId = seeded.body.traceIds[0];

    await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${teamB.apiKey}`)
      .send({ arguments: { city: 'Paris' }, traceContext: { traceId: teamATraceId, parentSpanId: 's1' } })
      .expect(200);

    const span = await prisma.span.findFirst({ where: { kind: 'tool' } });
    expect(span).not.toBeNull();
    expect(span?.traceId).not.toBe(teamATraceId); // never crosses the tenant boundary
    expect(span?.parentSpanRef).toBeNull(); // the parent belonged to the refused trace
    // Team A's trace is untouched: still exactly its one seeded span.
    const teamATrace = await prisma.trace.findUnique({ where: { id: teamATraceId } });
    expect(teamATrace?.spanCount).toBe(1);
  });
});

/**
 * Issue #452 — a tool call that failed must produce a red span, and the trace it lands
 * in must be red with it. Every test here drives the real endpoint against the local
 * stub server and then reads the span row back out of Postgres, because the bug being
 * fixed was precisely that the HTTP response looked fine while the stored span lied.
 */
describe('POST /tools/:id/execute — failure classification', () => {
  /** Creates a tool with one committed http version and returns its id. */
  async function makeTool(apiKey: string, name: string, executor: Record<string, unknown>) {
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name })
      .expect(201);
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object', properties: { city: { type: 'string' } } },
        executor,
      })
      .expect(201);
    return t.body.id as string;
  }

  it('records a non-2xx upstream as an error span but still returns the body', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/down`,
      method: 'GET',
    });

    // The call does NOT throw. Whether a failed tool stops the agent is the caller's
    // decision; making the trace tell the truth is ours.
    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    expect(res.body.status).toBe(503);
    expect(res.body.result).toEqual({ error: 'service unavailable' });
    expect(res.body.error).toEqual({ type: 'http_status', message: 'Upstream returned HTTP 503.' });

    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.status).toBe('error');
    expect(span.errorMessage).toBe('Upstream returned HTTP 503.');
    expect(span.attributes).toMatchObject({ errorType: 'http_status', httpStatus: 503 });

    // The rollup has to follow, or the trace list still shows a green row.
    const trace = await prisma.trace.findUniqueOrThrow({ where: { id: span.traceId } });
    expect(trace.status).toBe('error');

    // The upstream body is kept — "what did it actually say" is the first question
    // anyone asks of a red span.
    const payload = await prisma.spanPayload.findFirstOrThrow({ where: { spanId: span.id } });
    expect(payload.output).toEqual({ error: 'service unavailable' });
  });

  it('classifies a 200 the tool owner calls a failure via failureWhen', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/soft-error`,
      method: 'GET',
      failureWhen:
        'function transform(input) { return input.body.error ? { type: "upstream", message: input.body.error } : null; }',
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Atlantis' } })
      .expect(200);

    expect(res.body.status).toBe(200); // the protocol saw nothing wrong
    expect(res.body.error).toEqual({ type: 'tool_declared', message: 'location not found' });

    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.status).toBe('error');
    expect(span.attributes).toMatchObject({ errorType: 'tool_declared', httpStatus: 200 });
  });

  it('runs failureWhen on the RAW body, so a responseTransform cannot hide the error', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    // This transform is exactly the trap: it discards `error` and hands the model a
    // tidy object. A detector reading the transformed result would see nothing wrong.
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/soft-error`,
      method: 'GET',
      responseTransform: 'function transform(input) { return { city: "unknown" }; }',
      failureWhen:
        'function transform(input) { return input.body.error ? { message: input.body.error } : null; }',
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Atlantis' } })
      .expect(200);

    expect(res.body.result).toEqual({ city: 'unknown' });
    expect(res.body.error?.type).toBe('tool_declared');
    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.status).toBe('error');
  });

  it('records a resultSchema mismatch as a warning, leaving the span ok', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/wrong-shape`,
      method: 'GET',
      resultSchema: { type: 'object', properties: { tempC: { type: 'number' } }, required: ['tempC'] },
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    expect(res.body.error).toBeUndefined();
    expect(res.body.warning?.type).toBe('schema_mismatch');

    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    // Warn by default: our own declaration may be the wrong one, and a check that cries
    // wolf gets switched off, taking the real signal with it.
    expect(span.status).toBe('ok');
    expect(span.attributes).toMatchObject({
      errorType: 'schema_mismatch',
      warning: { type: 'schema_mismatch' },
    });
    const trace = await prisma.trace.findUniqueOrThrow({ where: { id: span.traceId } });
    expect(trace.status).toBe('ok');
  });

  it('promotes a resultSchema mismatch to an error when the tool asks for it', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/wrong-shape`,
      method: 'GET',
      resultSchema: { type: 'object', properties: { tempC: { type: 'number' } }, required: ['tempC'] },
      resultSchemaSeverity: 'error',
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    expect(res.body.error?.type).toBe('schema_mismatch');
    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.status).toBe('error');
    expect(span.attributes).not.toMatchObject({ warning: expect.anything() });
  });

  it('lets the most authoritative detector win and keeps the others', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    // A 503 whose body ALSO fails the declared schema. The protocol's verdict is a fact
    // and outranks an inferred mismatch, but the mismatch must not be silently dropped.
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/down`,
      method: 'GET',
      resultSchema: { type: 'object', required: ['tempC'] },
      resultSchemaSeverity: 'error',
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    expect(res.body.error?.type).toBe('http_status');
    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.attributes).toMatchObject({
      errorType: 'http_status',
      alsoDetected: [{ errorType: 'schema_mismatch' }],
    });
  });

  it('keeps a matching result green', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const toolId = await makeTool(apiKey, 'get_weather', {
      type: 'http',
      url: `${baseUrl}/weather`,
      method: 'GET',
      responseTransform: 'function transform(input) { return input.body.data; }',
      resultSchema: { type: 'object', properties: { tempC: { type: 'number' } }, required: ['tempC'] },
      failureWhen: 'function transform(input) { return input.body.error ? { message: "bad" } : null; }',
    });

    const res = await request(app)
      .post(`/api/v1/tools/${toolId}/execute`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ arguments: { city: 'Paris' } })
      .expect(200);

    expect(res.body.result).toEqual({ tempC: 18 });
    expect(res.body.error).toBeUndefined();
    expect(res.body.warning).toBeUndefined();
    const span = await prisma.span.findFirstOrThrow({ where: { kind: 'tool', name: 'get_weather' } });
    expect(span.status).toBe('ok');
    expect(span.attributes).not.toMatchObject({ errorType: expect.anything() });
  });

  it('refuses a failureWhen that does not compile, at commit time', async () => {
    const { apiKey } = await signupTestUserWithApiKey(app);
    const t = await request(app)
      .post('/api/v1/tools')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'broken_detector' })
      .expect(201);
    // A detector that never runs is worse than none: the tool would read as one that
    // simply never fails.
    await request(app)
      .post(`/api/v1/tools/${t.body.id}/versions`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        parametersSchema: { type: 'object' },
        executor: {
          type: 'http',
          url: `${baseUrl}/weather`,
          method: 'GET',
          failureWhen: 'function transform(input) { return {',
        },
      })
      .expect(400);
  });
});
