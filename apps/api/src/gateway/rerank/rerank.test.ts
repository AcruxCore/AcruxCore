import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { AppError } from '../../shared/errors';
import {
  authedAgent,
  FAKE_JINA_KEY,
  registerFakeModels,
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
  it('must be kind rerank on a Jina connection, and a Jina connection serves only rerank models', async () => {
    const { agent, jinaConnectionId } = await arrange();
    const openai = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai_compatible', label: 'or', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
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
    const rerankOnOpenAi = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'o-rerank', upstreamModel: 'x', credentialId: openai.body.id, kind: 'rerank' })
      .expect(400);
    expect(rerankOnOpenAi.body.error.code).toBe('MODEL_KIND_MISMATCH');

    const listed = await agent.get('/api/v1/gateway/models?kind=rerank').expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({ kind: 'rerank', provider: 'jina', upstreamModel: 'jina-reranker-v3', inputPricePerM: 0.02 });

    // An edit cannot break the pairing either way.
    const rerankId = listed.body[0].id as string;
    expect((await agent.patch(`/api/v1/gateway/models/${rerankId}`).send({ credentialId: openai.body.id }).expect(400)).body.error.code).toBe(
      'MODEL_KIND_MISMATCH',
    );
    const chat = await agent.post('/api/v1/gateway/models').send({ kind: 'chat', publicName: 'o-chat', upstreamModel: 'x', credentialId: openai.body.id }).expect(201);
    expect((await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ credentialId: jinaConnectionId }).expect(400)).body.error.code).toBe(
      'MODEL_KIND_MISMATCH',
    );
    expect((await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ kind: 'rerank' }).expect(400)).body.error.code).toBe('MODEL_KIND_MISMATCH');
    await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ kind: 'rerank', credentialId: jinaConnectionId }).expect(200);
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
