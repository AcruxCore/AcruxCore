import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent } from '../../test-utils';
import { allowLoopbackForTests, resetSsrfAllowlist } from '../../tools/execute/safe-fetch';
import { SpansRepository } from '../../traces/spans/spans.repository';
import { AppError } from '../../shared/errors';
import { estimateTokens } from '../providers/token-estimate';
import { EmbeddingService } from './embedding.service';

const app = createApp();
const embeddings = new EmbeddingService();

let server: http.Server;
let baseUrl: string;
/** Each `/embeddings` request body the fake received, in order. */
let received: Array<{ model: string; input: string[] }> = [];
/** When set, the fake answers every request with this status and body. */
let failWith: { status: number; body: string } | null = null;
/** When set, writes the whole answer itself (an HTML page, a stalled body, a body with no usage). */
let answerWith: ((res: http.ServerResponse, body: { model: string; input: string[] }) => void) | null = null;

beforeAll(async () => {
  allowLoopbackForTests();
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      // Saving a connection tests its key with GET /models; that is not a call under test.
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'probe' }], models: [] }));
        return;
      }
      const body = JSON.parse(raw) as { model: string; input: string[] };
      received.push(body);
      if (answerWith) {
        answerWith(res, body);
        return;
      }
      if (failWith) {
        res.writeHead(failWith.status, { 'Content-Type': 'application/json' });
        res.end(failWith.body);
        return;
      }
      // Answer out of order on purpose: the adapter must sort by `index`.
      const data = body.input.map((text, index) => ({ object: 'embedding', index, embedding: [text.length, 1, 0] })).reverse();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data, model: body.model, usage: { prompt_tokens: body.input.length * 2, total_tokens: body.input.length * 2 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/v1`;
});

beforeEach(() => {
  received = [];
  failWith = null;
  answerWith = null;
});

afterAll(async () => {
  resetSsrfAllowlist();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

/** A team with an OpenAI-compatible connection pointed at the fake and one model on it. */
async function arrange(provider: 'openai_compatible' | 'anthropic' = 'openai_compatible') {
  const { agent, teamId } = await authedAgent(app);
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send(
      provider === 'anthropic'
        ? { provider: 'anthropic', label: 'claude', apiKey: 'sk-ant-0000000000AB12', config: {} }
        : { provider: 'openai_compatible', label: 'fake', apiKey: 'sk-fake-00000000000AB12', config: { base_url: baseUrl } },
    )
    .expect(201);
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'chat', publicName: `emb-${randomUUID()}`, upstreamModel: 'text-embedding-3-small', credentialId: conn.body.id, inputPricePerM: 0.02 })
    .expect(201);
  return { agent, teamId, modelId: model.body.id as string, publicName: model.body.publicName as string };
}

describe('EmbeddingService', () => {
  it('embeds 130 inputs in three batches of at most 64 and keeps input order', async () => {
    const { teamId, modelId } = await arrange();
    const inputs = Array.from({ length: 130 }, (_, i) => 'x'.repeat(i + 1));

    const out = await embeddings.embed({ teamId }, modelId, inputs);

    expect(received.map((r) => r.input.length)).toEqual([64, 64, 2]);
    expect(received[0]!.model).toBe('text-embedding-3-small');
    expect(out.vectors).toHaveLength(130);
    expect(out.vectors.map((v) => v[0])).toEqual(inputs.map((s) => s.length));
    expect(out.dimensions).toBe(3);
    expect(out.promptTokens).toBe(260);
  });

  it('records one gateway_requests row per call, priced on input tokens', async () => {
    const { teamId, modelId } = await arrange();

    await embeddings.embed({ teamId }, modelId, ['alpha', 'beta']);

    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('success');
    expect(rows[0]!.promptTokens).toBe(4);
    expect(rows[0]!.completionTokens).toBe(0);
    expect(rows[0]!.costUsd?.toNumber()).toBeCloseTo((4 * 0.02) / 1e6, 12);
    expect((rows[0]!.meta as { kind?: string }).kind).toBe('embedding');
  });

  it('writes an embedding span under the parent it is given', async () => {
    const { teamId, modelId, publicName } = await arrange();
    const spans = new SpansRepository();
    const trace = await spans.createTrace({ teamId, name: 'parent', nameIsDerived: false, startedAt: new Date() });
    const parentSpanRef = randomUUID();
    await spans.appendSpan({ teamId, traceId: trace.id, spanRef: parentSpanRef, kind: 'agent', name: 'agent', startedAt: new Date() });

    await embeddings.embed({ teamId }, modelId, ['q'], { traceId: trace.id, parentSpanRef });

    const rows = await prisma.span.findMany({ where: { traceId: trace.id, kind: 'embedding' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.parentSpanRef).toBe(parentSpanRef);
    expect(rows[0]!.model).toBe(publicName);
    expect(rows[0]!.promptTokens).toBe(2);
    expect(rows[0]!.gatewayRequestId).not.toBeNull();
  });

  it('refuses a provider with no embeddings API with 422 EMBEDDINGS_UNSUPPORTED', async () => {
    const { teamId, modelId } = await arrange('anthropic');
    await expect(embeddings.embed({ teamId }, modelId, ['q'])).rejects.toMatchObject({
      statusCode: 422,
      code: 'EMBEDDINGS_UNSUPPORTED',
    });
  });

  it("passes the provider's own reason through when it rejects the model", async () => {
    const { teamId, modelId } = await arrange();
    failWith = { status: 400, body: JSON.stringify({ error: { message: 'gpt-4o-mini is not an embedding model' } }) };
    await expect(embeddings.embed({ teamId }, modelId, ['q'])).rejects.toThrow(/not an embedding model/);
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows.map((r) => r.status)).toEqual(['error']);
  });

  it("is 404 for another team's model and 403 when the key does not allow it", async () => {
    const { modelId, publicName, teamId } = await arrange();
    const other = await authedAgent(app);
    await expect(embeddings.embed({ teamId: other.teamId }, modelId, ['q'])).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      embeddings.embed({ teamId, allowedModels: [`not-${publicName}`] }, modelId, ['q']),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("counts every provider batch against the caller's RPM limit, recording the batches billed before the refusal", async () => {
    const { teamId, modelId } = await arrange();
    const inputs = Array.from({ length: 130 }, (_, i) => `chunk ${i}`);

    // 130 inputs are three upstream requests; a limit of 2 per minute must stop the third.
    await expect(embeddings.embed({ teamId, maxRpm: 2 }, modelId, inputs)).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });

    expect(received).toHaveLength(2);
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'error', promptTokens: 256, errorCode: 'RATE_LIMITED' });
  });

  it("counts each batch's tokens against the caller's TPM limit before sending the next", async () => {
    const { teamId, modelId } = await arrange();
    const inputs = Array.from({ length: 130 }, (_, i) => `chunk ${i}`);

    // The fake bills 2 tokens per input: 128 after batch 1, 256 after batch 2, past the 200 cap.
    await expect(embeddings.embed({ teamId, maxTpm: 200 }, modelId, inputs)).rejects.toMatchObject({ statusCode: 429 });

    expect(received).toHaveLength(2);
  });

  it('maps a 200 whose body is not JSON (a proxy HTML page) to a provider error', async () => {
    const { teamId, modelId } = await arrange();
    answerWith = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Welcome to nginx!</body></html>');
    };

    const err = await embeddings.embed({ teamId }, modelId, ['q']).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    // Not retriable: the same base_url serves the same page next time, so it is mapped the
    // way every permanent provider failure is (409, no SDK retry).
    expect(err).toMatchObject({ statusCode: 409, code: 'PROVIDER_REJECTED', message: expect.stringMatching(/not JSON/) });
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows.map((r) => r.status)).toEqual(['error']);
  });

  it('maps a deadline that passes while the body is still arriving to PROVIDER_TIMEOUT', async () => {
    const { teamId, modelId } = await arrange();
    answerWith = (res) => {
      // Headers and the start of the body, then nothing: the caller's deadline fires mid-read.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"object":"list","data":[');
    };

    const err = await embeddings.embed({ teamId, chainDeadlineMs: 300 }, modelId, ['q']).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 503, code: 'PROVIDER_TIMEOUT', upstreamReplied: false });
  });

  it('estimates the prompt tokens, and marks them estimated, when the host reports no usage', async () => {
    const { teamId, modelId } = await arrange();
    answerWith = (res, body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', model: body.model, data: body.input.map((_, index) => ({ object: 'embedding', index, embedding: [1, 0, 0] })) }));
    };
    const inputs = ['The quick brown fox jumps over the lazy dog.', 'Pack my box with five dozen liquor jugs.'];
    const expected = inputs.reduce((n, t) => n + estimateTokens(t, 'text-embedding-3-small'), 0);

    const out = await embeddings.embed({ teamId }, modelId, inputs);

    expect(expected).toBeGreaterThan(0);
    expect(out.promptTokens).toBe(expected);
    const [row] = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(row).toMatchObject({ status: 'success', promptTokens: expected });
    expect(row!.costUsd?.toNumber()).toBeCloseTo((expected * 0.02) / 1e6, 12);
    expect((row!.meta as Record<string, unknown>).usageEstimated).toBe(true);
  });

  it('does not mark usage estimated when the host reports it', async () => {
    const { teamId, modelId } = await arrange();
    await embeddings.embed({ teamId }, modelId, ['alpha']);
    const [row] = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect((row!.meta as Record<string, unknown>).usageEstimated).toBeUndefined();
  });
});
