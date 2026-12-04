import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { AppError } from '../../shared/errors';
import {
  authedAgent,
  FAKE_COHERE_KEY,
  FAKE_JINA_KEY,
  FAKE_OPENROUTER_KEY,
  registerFakeCohereReranker,
  registerFakeModels,
  registerFakeOpenRouterReranker,
  registerFakeReranker,
  startFakeProvider,
  type FakeProvider,
} from '../../test-utils';
import { RerankService } from './rerank.service';

const app = createApp();
const reranker = new RerankService();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const rerank = await registerFakeReranker(authed.agent, fake);
  return { ...authed, ...models, ...rerank };
}

const rerankRows = (teamId: string) =>
  prisma.gatewayRequest.findMany({ where: { teamId, meta: { path: ['kind'], equals: 'rerank' } }, orderBy: { createdAt: 'asc' } });

const DOCS = ['bananas are yellow', 'the capital of France is Paris', 'Paris hosts the Louvre museum in France'];

describe('Jina connections', () => {
  it('are created with or without a base URL, refuse an internal one, and list no models without calling Jina', async () => {
    const { agent } = await authedAgent(app);
    const plain = await agent.post('/api/v1/gateway/connections').send({ provider: 'jina', label: 'Jina', apiKey: 'jina_00000000AB12' }).expect(201);
    expect(plain.body).toMatchObject({ provider: 'jina', keyLastFour: 'AB12', config: {} });

    const internal = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'jina', label: 'Jina', apiKey: 'jina_00000000AB12', config: { base_url: 'http://169.254.169.254/v1' } })
      .expect(400);
    expect(internal.body.error.message).toContain('base_url');

    const listed = await agent.get(`/api/v1/gateway/connections/${plain.body.id}/models`).expect(200);
    expect(listed.body).toEqual({ ok: true, models: [] });
  });
});

describe('rerank models', () => {
  it('Jina serves only rerank models; OpenAI-compatible connections serve rerank too; other providers do not', async () => {
    const { agent, jinaConnectionId } = await arrange();
    const compatible = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai_compatible', label: 'or', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
      .expect(201);
    const native = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai', label: 'openai', apiKey: 'sk-fake-00000000000EF56' })
      .expect(201);

    const chatOnJina = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'j-chat', upstreamModel: 'jina-reranker-v3', credentialId: jinaConnectionId })
      .expect(400);
    expect(chatOnJina.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(chatOnJina.body.error.message).toContain('Rerank');
    for (const kind of ['embedding', 'decision']) {
      const res = await agent
        .post('/api/v1/gateway/models')
        .send({ publicName: `j-${kind}`, upstreamModel: 'jina-reranker-v3', credentialId: jinaConnectionId, kind })
        .expect(400);
      expect(res.body.error.code).toBe('MODEL_KIND_MISMATCH');
    }
    const rerankOnNative = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'n-rerank', upstreamModel: 'x', credentialId: native.body.id, kind: 'rerank' })
      .expect(400);
    expect(rerankOnNative.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(rerankOnNative.body.error.message).toContain('OpenAI-compatible');
    await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'o-rerank', upstreamModel: 'cohere/rerank-v3.5', credentialId: compatible.body.id, kind: 'rerank' })
      .expect(201);

    const listed = await agent.get('/api/v1/gateway/models?kind=rerank').expect(200);
    expect(listed.body.map((m: { provider: string }) => m.provider).sort()).toEqual(['jina', 'openai_compatible']);
    const jinaModel = listed.body.find((m: { provider: string }) => m.provider === 'jina');
    expect(jinaModel).toMatchObject({ kind: 'rerank', upstreamModel: 'jina-reranker-v3', inputPricePerM: 0.02 });

    // An edit cannot break the pairing: a rerank model may move to an OpenAI-compatible
    // connection but not to a native one, and a chat model may not move onto Jina.
    const rerankId = jinaModel.id as string;
    expect((await agent.patch(`/api/v1/gateway/models/${rerankId}`).send({ credentialId: native.body.id }).expect(400)).body.error.code).toBe(
      'MODEL_KIND_MISMATCH',
    );
    await agent.patch(`/api/v1/gateway/models/${rerankId}`).send({ credentialId: compatible.body.id }).expect(200);
    const chat = await agent.post('/api/v1/gateway/models').send({ kind: 'chat', publicName: 'o-chat', upstreamModel: 'x', credentialId: compatible.body.id }).expect(201);
    expect((await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ credentialId: jinaConnectionId }).expect(400)).body.error.code).toBe(
      'MODEL_KIND_MISMATCH',
    );
    const nativeChat = await agent.post('/api/v1/gateway/models').send({ kind: 'chat', publicName: 'n-chat', upstreamModel: 'x', credentialId: native.body.id }).expect(201);
    expect((await agent.patch(`/api/v1/gateway/models/${nativeChat.body.id}`).send({ kind: 'rerank' }).expect(400)).body.error.code).toBe('MODEL_KIND_MISMATCH');
    await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ kind: 'rerank' }).expect(200);
  });

  it('Test sends a one-document rerank with the team key and reports a provider failure', async () => {
    const { agent, rerankModelId } = await arrange();
    const ok = await agent.post(`/api/v1/gateway/models/${rerankModelId}/test`).expect(200);
    expect(ok.body).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]).toMatchObject({ model: 'jina-reranker-v3', top_n: 1, auth: `Bearer ${FAKE_JINA_KEY}` });
    expect(fake.rerankRequests[0]!.documents).toHaveLength(1);
    expect(fake.chatRequests).toHaveLength(0);

    fake.onRerank(null);
    const failed = await agent.post(`/api/v1/gateway/models/${rerankModelId}/test`).expect(200);
    expect(failed.body.ok).toBe(false);
    expect(failed.body.error).toContain('rerank backend down');
  });
});

describe('RerankService', () => {
  it("reranks on the team's connection and logs the call with its connection, model and cost", async () => {
    const { teamId, rerankModelId, rerankModel, jinaConnectionId } = await arrange();
    const out = await reranker.rerank({ teamId }, rerankModelId, 'capital of France Paris', DOCS, 2);

    expect(out.results.map((r) => r.index)).toEqual([1, 2]);
    expect(out.tokens).toBe(3); // the fake bills one token per document
    expect(out.model).toBe(rerankModel);
    expect(out.costUsd).toBeCloseTo((3 / 1e6) * 0.02, 12);
    expect(fake.rerankRequests[0]).toMatchObject({ model: 'jina-reranker-v3', top_n: 2, auth: `Bearer ${FAKE_JINA_KEY}`, documents: DOCS });

    const [row] = await rerankRows(teamId);
    expect(row).toMatchObject({
      id: out.gatewayRequestId,
      provider: 'jina',
      providerConnectionId: jinaConnectionId,
      gatewayModelId: rerankModelId,
      requestedModel: rerankModel,
      resolvedModel: 'jina-reranker-v3',
      status: 'success',
      promptTokens: 3,
      totalTokens: 3,
      errorCode: null,
      meta: { kind: 'rerank', documents: 3 },
    });
    expect(row!.costUsd!.toNumber()).toBeCloseTo(out.costUsd!, 10);
  });

  it('turns a provider failure into 502 RERANK_FAILED carrying the error row id', async () => {
    const { teamId, rerankModelId } = await arrange();
    fake.onRerank(null);
    const err = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 2).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 502, code: 'RERANK_FAILED' });
    expect((err as AppError).message).toContain('rerank backend down');

    const [row] = await rerankRows(teamId);
    expect(row).toMatchObject({ status: 'error', errorCode: 'RERANK_FAILED', providerConnectionId: expect.any(String), totalTokens: 0 });
    expect((err as AppError).trace?.requestId).toBe(row!.id);
  });

  it('wraps an aborted call as RERANK_FAILED too, so the span can still link its row', async () => {
    const { teamId, rerankModelId } = await arrange();
    const err = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 2, AbortSignal.abort()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 502, code: 'RERANK_FAILED' });
    const [row] = await rerankRows(teamId);
    expect((err as AppError).trace?.requestId).toBe(row!.id);
  });

  it("honours a key's model and provider allow-lists and its RPM limit, without calling Jina", async () => {
    const { agent, teamId, rerankModelId, rerankModel } = await arrange();
    await expect(reranker.rerank({ teamId, allowedModels: [`not-${rerankModel}`] }, rerankModelId, 'q', DOCS, 1)).rejects.toMatchObject({
      statusCode: 403,
      code: 'MODEL_NOT_ALLOWED',
    });
    await expect(reranker.rerank({ teamId, allowedProviders: ['openai'] }, rerankModelId, 'q', DOCS, 1)).rejects.toMatchObject({
      statusCode: 403,
      code: 'PROVIDER_NOT_ALLOWED',
    });
    expect(fake.rerankRequests).toHaveLength(0);

    const key = await agent.post('/api/v1/gateway/keys').send({ name: 'one-a-minute', maxRpm: 1 }).expect(201);
    const ctx = { teamId, virtualKeyId: key.body.id as string, maxRpm: 1 };
    await reranker.rerank(ctx, rerankModelId, 'q', DOCS, 1);
    await expect(reranker.rerank(ctx, rerankModelId, 'q', DOCS, 1)).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(fake.rerankRequests).toHaveLength(1);
    expect(await rerankRows(teamId)).toHaveLength(1);
  });

  it('refuses a model that is not a rerank model, or not the team’s', async () => {
    const { teamId, chatModelId } = await arrange();
    await expect(reranker.rerank({ teamId }, chatModelId, 'q', DOCS, 1)).rejects.toMatchObject({ statusCode: 400, code: 'MODEL_KIND_MISMATCH' });
    const other = await arrange();
    await expect(reranker.rerank({ teamId }, other.rerankModelId, 'q', DOCS, 1)).rejects.toMatchObject({ statusCode: 404 });
    expect(fake.rerankRequests).toHaveLength(0);
  });

  it('probe sends one document and answers 400 RERANK_PROBE_FAILED with the provider message; it logs no usage', async () => {
    const { teamId, rerankModelId } = await arrange();
    await reranker.probe(teamId, rerankModelId);
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]!.documents).toHaveLength(1);

    fake.onRerank(null);
    const err = await reranker.probe(teamId, rerankModelId).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'RERANK_PROBE_FAILED' });
    expect((err as AppError).message).toContain('rerank backend down');
    expect(await rerankRows(teamId)).toHaveLength(0);
  });
});

describe('rerank on an OpenAI-compatible connection (OpenRouter)', () => {
  async function arrangeOpenRouter(opts: { inputPricePerM?: number } = {}) {
    const authed = await authedAgent(app);
    const rerank = await registerFakeOpenRouterReranker(authed.agent, fake, opts);
    return { ...authed, ...rerank };
  }

  it("posts to the connection's /rerank with its key and headers, and logs the cost the provider reports", async () => {
    const { agent, teamId, rerankModelId, rerankModel, connectionId } = await arrangeOpenRouter();
    // A Cohere model on OpenRouter bills per search, not per token, and states the cost.
    fake.onRerankEnvelope(() => ({ id: 'gen-rerank-1', model: 'rerank-v3.5', usage: { search_units: 1, cost: 0.002 }, provider: 'Cohere' }));

    const out = await reranker.rerank({ teamId }, rerankModelId, 'capital of France Paris', DOCS, 2);
    expect(out.results.map((r) => r.index)).toEqual([1, 2]);
    expect(out).toMatchObject({ model: rerankModel, provider: 'openai_compatible', tokens: 0, costUsd: 0.002 });
    expect(fake.rerankRequests[0]).toMatchObject({
      model: 'cohere/rerank-v3.5',
      query: 'capital of France Paris',
      documents: DOCS,
      top_n: 2,
      auth: `Bearer ${FAKE_OPENROUTER_KEY}`,
    });
    expect(fake.rerankRequests[0]!.headers['x-title']).toBe('AcruxCore tests');

    const [row] = await rerankRows(teamId);
    expect(row).toMatchObject({
      id: out.gatewayRequestId,
      provider: 'openai_compatible',
      providerConnectionId: connectionId,
      gatewayModelId: rerankModelId,
      resolvedModel: 'rerank-v3.5',
      status: 'success',
      totalTokens: 0,
      meta: { kind: 'rerank', documents: 3, searchUnits: 1 },
    });
    expect(row!.costUsd!.toNumber()).toBeCloseTo(0.002, 10);

    // The model's Test button reaches the same endpoint.
    const tested = await agent.post(`/api/v1/gateway/models/${rerankModelId}/test`).expect(200);
    expect(tested.body).toMatchObject({ ok: true });
    expect(fake.rerankRequests).toHaveLength(2);
  });

  it("prices billed tokens at the team's input price, and falls back to the reported cost when no price applies", async () => {
    const { teamId, rerankModelId } = await arrangeOpenRouter({ inputPricePerM: 0.05 });

    fake.onRerankEnvelope(() => ({ model: 'rerank-5-fast', usage: { total_tokens: 40, cost: 0.123 } }));
    const perToken = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1);
    expect(perToken.tokens).toBe(40);
    expect(perToken.costUsd).toBeCloseTo((40 / 1e6) * 0.05, 12);

    // A per-search answer has no tokens, and this model has no per-search price.
    fake.onRerankEnvelope(() => ({ model: 'rerank-v3.5', usage: { search_units: 1, cost: 0.002 } }));
    const perSearch = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1);
    expect(perSearch).toMatchObject({ tokens: 0, costUsd: 0.002 });
  });

  it("passes on the host's error when it has no rerank endpoint", async () => {
    const { teamId, rerankModelId } = await arrangeOpenRouter();
    fake.onRerank(null);
    const err = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 502, code: 'RERANK_FAILED' });
    expect((err as AppError).message).toContain('rerank backend down');
  });
});

describe('rerank on a Cohere connection', () => {
  it('Cohere connections are created without calling Cohere, list no models, and serve only rerank models', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent.post('/api/v1/gateway/connections').send({ provider: 'cohere', label: 'Cohere', apiKey: 'co_0000000000EF56' }).expect(201);
    expect(conn.body).toMatchObject({ provider: 'cohere', keyLastFour: 'EF56', config: {} });
    expect((await agent.get(`/api/v1/gateway/connections/${conn.body.id}/models`).expect(200)).body).toEqual({ ok: true, models: [] });

    const chat = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'co-chat', upstreamModel: 'command-a', credentialId: conn.body.id })
      .expect(400);
    expect(chat.body.error.code).toBe('MODEL_KIND_MISMATCH');
  });

  it('sends Cohere v2 rerank with the team key and prices search units at the per-1,000-search price', async () => {
    const { agent, teamId } = await authedAgent(app);
    const { rerankModelId, connectionId } = await registerFakeCohereReranker(agent, fake, { searchPricePerK: 2 });
    const listed = await agent.get('/api/v1/gateway/models?kind=rerank').expect(200);
    expect(listed.body[0]).toMatchObject({ provider: 'cohere', upstreamModel: 'rerank-v3.5', searchPricePerK: 2 });

    fake.onRerankEnvelope(() => ({ id: 'co-1', meta: { api_version: { version: '2' }, billed_units: { search_units: 1 } } }));
    const out = await reranker.rerank({ teamId }, rerankModelId, 'capital of France Paris', DOCS, 2);
    expect(out.results.map((r) => r.index)).toEqual([1, 2]);
    expect(out).toMatchObject({ provider: 'cohere', tokens: 0 });
    expect(out.costUsd).toBeCloseTo(0.002, 12);
    expect(fake.rerankRequests[0]).toMatchObject({ model: 'rerank-v3.5', top_n: 2, documents: DOCS, auth: `Bearer ${FAKE_COHERE_KEY}` });

    const [row] = await rerankRows(teamId);
    expect(row).toMatchObject({ provider: 'cohere', providerConnectionId: connectionId, resolvedModel: 'rerank-v3.5', meta: { kind: 'rerank', documents: 3, searchUnits: 1 } });
    expect(row!.costUsd!.toNumber()).toBeCloseTo(0.002, 10);
  });

  it('prices a token-billed Cohere model (rerank-v5.0) at its input price, and logs no cost when no price applies', async () => {
    const { agent, teamId } = await authedAgent(app);
    const { rerankModelId } = await registerFakeCohereReranker(agent, fake, { upstreamModel: 'rerank-v5.0-fast', inputPricePerM: 0.02 });
    fake.onRerankEnvelope(() => ({ id: 'co-2', meta: { billed_units: { input_tokens: 25 } } }));
    const out = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1);
    expect(out.tokens).toBe(25);
    expect(out.costUsd).toBeCloseTo((25 / 1e6) * 0.02, 12);

    // Billed per search, but the model has only a per-token price: Cohere states no cost, so none is logged.
    fake.onRerankEnvelope(() => ({ id: 'co-3', meta: { billed_units: { search_units: 1 } } }));
    expect((await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1)).costUsd).toBeNull();
  });

  it('turns a refused Cohere call into 502 RERANK_FAILED with the provider reason', async () => {
    const { agent, teamId } = await authedAgent(app);
    const { rerankModelId } = await registerFakeCohereReranker(agent, fake);
    fake.onRerank(null);
    const err = await reranker.rerank({ teamId }, rerankModelId, 'q', DOCS, 1).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 502, code: 'RERANK_FAILED' });
    expect((err as AppError).message).toContain('rerank backend down');
  });
});
