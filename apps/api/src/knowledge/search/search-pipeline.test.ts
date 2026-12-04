import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  authedAgent,
  FAKE_JINA_KEY,
  registerFakeCohereReranker,
  registerFakeModels,
  registerFakeOpenRouterReranker,
  registerFakeReranker,
  startFakeProvider,
  type FakeProvider,
} from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';
import { KnowledgeService } from '../knowledge.service';
import { SpansRepository } from '../../traces/spans/spans.repository';
import { randomUUID } from 'node:crypto';
import { candidateCount } from './search-pipeline';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

/** A base with three one-chunk documents, all ingested. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const reranker = await registerFakeReranker(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  for (const [filename, text] of [
    ['cats.txt', 'Cats purr softly when they are content.'],
    ['dogs.txt', 'Dogs bark loudly at strangers.'],
    ['rockets.txt', 'Rockets launch from the pad with a roar.'],
  ]) {
    const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename, text }).expect(201);
    await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  }
  return { ...authed, ...models, ...reranker, kbId };
}

describe('search pipeline: rerank and decide', () => {
  it('rerank reorders and trims to topK', async () => {
    const { agent, kbId, rerankModelId } = await arrange();
    const plain = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'a cat purring', topK: 2 }).expect(200);
    expect(plain.body.data[0].filename).toBe('cats.txt');
    expect(plain.body.data[0].rerankScore).toBeUndefined();
    expect(plain.body.dropped).toEqual([]);
    expect(plain.body.stages).toEqual({});
    expect(fake.rerankRequests).toHaveLength(0);

    fake.onRerank((_q, docs) => docs.map((d) => (d.includes('Rockets') ? 9 : 1)));
    const res = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .send({ query: 'a cat purring', topK: 2, rerankModelId })
      .expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]).toMatchObject({ filename: 'rockets.txt', rerankScore: 9 });
    expect(res.body.stages).toEqual({ rerank: { ok: true } });
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]).toMatchObject({ model: 'jina-reranker-v3', query: 'a cat purring', top_n: 2 });
    // Every candidate chunk of the 3-document base went to the reranker.
    expect(fake.rerankRequests[0]!.documents).toHaveLength(3);
    // The team's own Jina key, from its connection.
    expect(fake.rerankRequests[0]!.auth).toBe(`Bearer ${FAKE_JINA_KEY}`);
  });

  it('decider drops irrelevant chunks and reports them', async () => {
    const { agent, kbId, decideModelId } = await arrange();

    const res = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .send({ query: 'cats purr', topK: 3, deciderModelId: decideModelId })
      .expect(200);

    expect(res.body.data.map((h: { filename: string }) => h.filename)).toEqual(['cats.txt']);
    expect(res.body.data[0].decision).toBe(0.9);
    expect(res.body.dropped.map((h: { filename: string }) => h.filename).sort()).toEqual(['dogs.txt', 'rockets.txt']);
    expect(res.body.dropped[0].decision).toBe(0.1);
    expect(res.body.stages).toEqual({ decide: { ok: true } });

    expect(fake.decisionRequests).toHaveLength(1);
    const { state, questions } = fake.decisionRequests[0]!;
    expect(state.startsWith('Search query: cats purr\n\n[1] ')).toBe(true);
    expect(state).not.toContain("User's message");
    expect(Object.keys(questions)).toEqual(['c1', 'c2', 'c3']);

    // A threshold above every probability drops everything.
    const strict = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .send({ query: 'cats purr', topK: 3, deciderModelId: decideModelId, deciderThreshold: 0.95 })
      .expect(200);
    expect(strict.body.data).toEqual([]);
    expect(strict.body.dropped).toHaveLength(3);
  });

  it('a failing rerank or decider never fails the search', async () => {
    const { agent, kbId, decideModelId, rerankModelId } = await arrange();
    const plain = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'cats purr', topK: 2 }).expect(200);

    fake.onRerank(null);
    fake.onDecide(null);
    const res = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .send({ query: 'cats purr', topK: 2, rerankModelId, deciderModelId: decideModelId })
      .expect(200);

    expect(res.body.stages.rerank.ok).toBe(false);
    expect(res.body.stages.rerank.error).toEqual(expect.any(String));
    expect(res.body.stages.decide.ok).toBe(false);
    expect(res.body.data.map((h: { chunkId: string }) => h.chunkId)).toEqual(plain.body.data.map((h: { chunkId: string }) => h.chunkId));
    expect(res.body.dropped).toEqual([]);
  });

  it('a rerank model must be one of the team\'s rerank models', async () => {
    const { agent, kbId, chatModelId, chatModel } = await arrange();
    const wrongKind = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', rerankModelId: chatModelId }).expect(400);
    expect(wrongKind.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(wrongKind.body.error.message).toContain(`"${chatModel}"`);
    expect(wrongKind.body.error.message).toContain('set its kind to Rerank');
    const other = await arrange();
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', rerankModelId: other.rerankModelId }).expect(404);
    expect(fake.rerankRequests).toHaveLength(0);
  });

  it('a malformed setting is a 400', async () => {
    const { agent, kbId } = await arrange();
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', rerankModelId: 'jina-reranker-v3' }).expect(400);
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', deciderThreshold: 1.5 }).expect(400);
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', deciderModelId: 'not-a-uuid' }).expect(400);
  });

  it("another team's decider model is a 404", async () => {
    const { agent, kbId } = await arrange();
    const other = await arrange();
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', deciderModelId: other.decideModelId }).expect(404);
  });

  describe("rerank on the team's connection", () => {
    const rerankRows = (teamId: string) =>
      prisma.gatewayRequest.findMany({ where: { teamId, meta: { path: ['kind'], equals: 'rerank' } }, orderBy: { createdAt: 'asc' } });

    it('writes one gateway_requests row per rerank call, with its connection, model and cost, and usage reads it', async () => {
      const { agent, teamId, kbId, rerankModelId, rerankModel, jinaConnectionId } = await arrange();
      await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'a cat purring', topK: 2, rerankModelId }).expect(200);
      fake.onRerank(null);
      const failed = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'a cat purring', topK: 2, rerankModelId }).expect(200);
      expect(failed.body.stages.rerank.ok).toBe(false);

      const rows = await rerankRows(teamId);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        provider: 'jina',
        requestedModel: rerankModel,
        resolvedModel: 'jina-reranker-v3',
        providerConnectionId: jinaConnectionId,
        gatewayModelId: rerankModelId,
        virtualKeyId: null,
        status: 'success',
        promptTokens: 3, // the fake bills one token per document
        totalTokens: 3,
        completionTokens: 0,
        errorCode: null,
        meta: { kind: 'rerank', documents: 3 },
      });
      // Priced with the model's input price: 3 tokens at $0.02 per 1M.
      expect(rows[0]!.costUsd!.toNumber()).toBeCloseTo((3 / 1e6) * 0.02, 12);
      expect(rows[1]).toMatchObject({ status: 'error', errorCode: 'RERANK_FAILED', totalTokens: 0, gatewayModelId: rerankModelId });

      // Usage groups by the upstream model, as for chat and embeddings.
      const byModel = await agent.get('/api/v1/gateway/usage?group_by=model').expect(200);
      expect(byModel.body.buckets).toContainEqual(expect.objectContaining({ key: 'jina-reranker-v3', requests: 2 }));
      const byProvider = await agent.get('/api/v1/gateway/usage?group_by=provider').expect(200);
      expect(byProvider.body.buckets).toContainEqual(expect.objectContaining({ key: 'jina', requests: 2 }));
      const log = await agent.get(`/api/v1/gateway/requests?model=${rerankModel}`).expect(200);
      expect(log.body.data).toHaveLength(2);
    });

    it('reranks a search on OpenRouter and on Cohere, logging each call at the cost its provider bills', async () => {
      const { agent, teamId, kbId } = await arrange();
      const openRouter = await registerFakeOpenRouterReranker(agent, fake);
      const cohere = await registerFakeCohereReranker(agent, fake, { searchPricePerK: 2 });
      fake.onRerank((_q, docs) => docs.map((d) => (d.includes('Rockets') ? 9 : 1)));

      fake.onRerankEnvelope(() => ({ model: 'rerank-v3.5', usage: { search_units: 1, cost: 0.002 }, provider: 'Cohere' }));
      const viaRouter = await agent
        .post(`/api/v1/knowledge-bases/${kbId}/search`)
        .send({ query: 'a cat purring', topK: 2, rerankModelId: openRouter.rerankModelId })
        .expect(200);
      expect(viaRouter.body.stages).toEqual({ rerank: { ok: true } });
      expect(viaRouter.body.data[0]).toMatchObject({ filename: 'rockets.txt', rerankScore: 9 });

      fake.onRerankEnvelope(() => ({ id: 'co-1', meta: { billed_units: { search_units: 1 } } }));
      const viaCohere = await agent
        .post(`/api/v1/knowledge-bases/${kbId}/search`)
        .send({ query: 'a cat purring', topK: 2, rerankModelId: cohere.rerankModelId })
        .expect(200);
      expect(viaCohere.body.stages).toEqual({ rerank: { ok: true } });
      expect(viaCohere.body.data[0]).toMatchObject({ filename: 'rockets.txt', rerankScore: 9 });

      const rows = await rerankRows(teamId);
      expect(rows.map((r) => [r.provider, r.gatewayModelId, r.costUsd?.toNumber()])).toEqual([
        ['openai_compatible', openRouter.rerankModelId, 0.002], // the cost OpenRouter stated
        ['cohere', cohere.rerankModelId, 0.002], // one search at $2 per 1,000
      ]);
      const byProvider = await agent.get('/api/v1/gateway/usage?group_by=provider').expect(200);
      expect(byProvider.body.buckets).toContainEqual(expect.objectContaining({ key: 'cohere', requests: 1 }));
    });

    it("skips the stage when the key's allow-list excludes the rerank model, and says why", async () => {
      const { agent, teamId, kbId, embedModel, rerankModel, rerankModelId } = await arrange();
      const key = await agent.post('/api/v1/gateway/keys').send({ name: 'embed-only', allowedModels: [embedModel] }).expect(201);
      const res = await request(app)
        .post(`/api/v1/knowledge-bases/${kbId}/search`)
        .set('Authorization', `Bearer ${key.body.key}`)
        .send({ query: 'a cat purring', topK: 2, rerankModelId })
        .expect(200);
      expect(res.body.stages.rerank).toEqual({ ok: false, error: expect.stringContaining(rerankModel) });
      expect(res.body.data).toHaveLength(2);
      expect(fake.rerankRequests).toHaveLength(0);
      expect(await rerankRows(teamId)).toHaveLength(0);
    });

    it('links the rerank span to its usage row, on success and on failure', async () => {
      const { teamId, kbId, rerankModelId, rerankModel } = await arrange();
      const settings = { topK: 2, rerankModelId, deciderModelId: null, deciderThreshold: 0.5 };
      for (const fail of [false, true]) {
        if (fail) fake.onRerank(null);
        const traceId = randomUUID();
        await new SpansRepository().createTrace({ id: traceId, teamId, nameIsDerived: false, startedAt: new Date() });
        const out = await new KnowledgeService().search({ teamId }, kbId, 'cats', settings, { traceId, parentSpanRef: randomUUID() });
        expect(out.stages.rerank?.ok).toBe(!fail);

        const span = await prisma.span.findFirstOrThrow({ where: { traceId, name: 'rerank' } });
        const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: span.gatewayRequestId! } });
        expect(row).toMatchObject({ teamId, gatewayModelId: rerankModelId, status: fail ? 'error' : 'success' });
        expect(span).toMatchObject({ kind: 'rerank', status: fail ? 'error' : 'ok', model: fail ? null : rerankModel, provider: fail ? null : 'jina' });
        expect(span.attributes).toMatchObject({ modelId: rerankModelId });
      }
    });
  });

  describe('decision span', () => {
    const service = new KnowledgeService();
    const settings = { topK: 3, rerankModelId: null, deciderModelId: null as string | null, deciderThreshold: 0.5 };

    async function withTrace(teamId: string) {
      const traceId = randomUUID();
      await new SpansRepository().createTrace({ id: traceId, teamId, nameIsDerived: false, startedAt: new Date() });
      return { traceId, parentSpanRef: randomUUID() };
    }
    const decisionSpan = async (traceId: string) => prisma.span.findFirst({ where: { traceId, name: 'decision' } });

    it('is one span of its own kind, with kept, dropped, threshold and the judge call\'s model and cost', async () => {
      const { teamId, kbId, decideModel, decideModelId } = await arrange();
      const trace = await withTrace(teamId);
      await service.search({ teamId }, kbId, 'cats purr', { ...settings, deciderModelId: decideModelId, deciderThreshold: 0.6 }, trace);

      const span = (await decisionSpan(trace.traceId))!;
      expect(span).toMatchObject({ kind: 'decision', status: 'ok', parentSpanRef: trace.parentSpanRef, model: decideModel, promptTokens: 336 });
      expect(span.attributes).toMatchObject({ kept: 1, dropped: 2, threshold: 0.6 });
      expect(Number(span.costUsd)).toBeGreaterThan(0);
      const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: span.gatewayRequestId! } });
      expect(row).toMatchObject({ gatewayModelId: decideModelId, status: 'success' });
      expect(await prisma.span.count({ where: { traceId: trace.traceId } })).toBe(2); // the embedding and the decision
    });

    it('stores no payload unless the caller asks for capture', async () => {
      const { teamId, kbId, decideModelId } = await arrange();
      const trace = await withTrace(teamId);
      await service.search({ teamId }, kbId, 'cats purr', { ...settings, deciderModelId: decideModelId }, trace);
      const span = (await decisionSpan(trace.traceId))!;
      expect(await prisma.spanPayload.findUnique({ where: { spanId: span.id } })).toBeNull();
    });

    it('records an error span when the decision call fails', async () => {
      const { teamId, kbId, decideModelId } = await arrange();
      fake.onDecide(null);
      const trace = await withTrace(teamId);
      const out = await service.search({ teamId }, kbId, 'cats purr', { ...settings, deciderModelId: decideModelId }, trace);

      expect(out.stages.decide?.ok).toBe(false);
      const span = (await decisionSpan(trace.traceId))!;
      expect(span).toMatchObject({ kind: 'decision', status: 'error' });
      expect(span.errorMessage).toEqual(expect.any(String));
      // Linked to the error row the failed call wrote.
      const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: span.gatewayRequestId! } });
      expect(row).toMatchObject({ gatewayModelId: decideModelId, status: 'error' });
    });

    it('records an error span when the failure comes before any provider call', async () => {
      const { agent, teamId, kbId } = await arrange();
      const conn = await agent
        .post('/api/v1/gateway/connections')
        .send({ provider: 'anthropic', label: 'claude', apiKey: 'sk-ant-0000000000AB12', config: {} })
        .expect(201);
      const model = await agent.post('/api/v1/gateway/models').send({ publicName: 'claude-x', upstreamModel: 'claude-x', credentialId: conn.body.id, kind: 'decision' }).expect(201);
      const trace = await withTrace(teamId);
      const out = await service.search({ teamId }, kbId, 'cats purr', { ...settings, deciderModelId: model.body.id }, trace);

      expect(out.stages.decide).toMatchObject({ ok: false });
      expect(fake.decisionRequests).toHaveLength(0);
      const span = (await decisionSpan(trace.traceId))!;
      expect(span).toMatchObject({ status: 'error', parentSpanRef: trace.parentSpanRef });
      expect(span.errorMessage).toMatch(/Decisions API/);
    });
  });
});

describe('candidateCount', () => {
  it.each([
    [2, 20],
    [5, 20],
    [13, 50],
    [20, 50],
  ])('topK %i with rerank fetches %i candidates', (topK, expected) => {
    expect(candidateCount(topK, true)).toBe(expected);
    expect(candidateCount(topK, false)).toBe(topK);
  });
});
