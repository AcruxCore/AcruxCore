import { randomUUID } from 'node:crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, createPromptWithVersion, registerFakeModels, registerFakeReranker, startFakeProvider, type FakeProvider } from '../../test-utils';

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

async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: 'support',
    messages: [{ role: 'system', content: 'You answer support questions.' }],
  });
  const kb = async (name: string) =>
    (await authed.agent.post('/api/v1/knowledge-bases').send({ name, embeddingModelId: models.embedModelId }).expect(201)).body.id as string;
  return { ...authed, ...models, promptId, kb };
}

describe('gateway model kinds', () => {
  it('requires a kind, stores it, returns it and filters the list by it', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai_compatible', label: 'fake', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
      .expect(201);
    const missing = await agent.post('/api/v1/gateway/models').send({ publicName: 'c', upstreamModel: 'fake-chat', credentialId: conn.body.id }).expect(400);
    expect(missing.body.error.code).toBe('VALIDATION_ERROR');
    expect(missing.body.error.message).toBe('kind is required: one of chat, embedding, decision, rerank.');
    expect(await prisma.gatewayModel.count({ where: { credentialId: conn.body.id } })).toBe(0);

    const chat = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'c', upstreamModel: 'fake-chat', credentialId: conn.body.id, kind: 'chat' })
      .expect(201);
    expect(chat.body.kind).toBe('chat');
    const emb = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'e', upstreamModel: 'fake-embed', credentialId: conn.body.id, kind: 'embedding' })
      .expect(201);
    expect(emb.body.kind).toBe('embedding');
    expect((await prisma.gatewayModel.findUniqueOrThrow({ where: { id: emb.body.id } })).kind).toBe('embedding');

    const embeddings = await agent.get('/api/v1/gateway/models?kind=embedding').expect(200);
    expect(embeddings.body.map((m: { publicName: string }) => m.publicName)).toEqual(['e']);
    const all = await agent.get('/api/v1/gateway/models').expect(200);
    expect(all.body).toHaveLength(2);
    await agent.get('/api/v1/gateway/models?kind=vision').expect(400);
    await agent.post('/api/v1/gateway/models').send({ publicName: 'x', upstreamModel: 'x', credentialId: conn.body.id, kind: 'vision' }).expect(400);

    const patched = await agent.patch(`/api/v1/gateway/models/${chat.body.id}`).send({ kind: 'decision' }).expect(200);
    expect(patched.body.kind).toBe('decision');
  });

  it("refuses a knowledge base whose embedding model is not an embedding model, before the probe", async () => {
    const { agent, chatModelId, chatModel, embedModelId } = await arrange();

    const created = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: chatModelId }).expect(400);
    expect(created.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(created.body.error.message).toContain(`"${chatModel}"`);
    expect(created.body.error.message).toContain('Edit the model in Gateway → Models and set its kind to Embedding');
    expect(fake.embedRequests).toHaveLength(0);

    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(201);
    fake.reset();
    const updated = await agent.patch(`/api/v1/knowledge-bases/${kb.body.id}`).send({ embeddingModelId: chatModelId }).expect(400);
    expect(updated.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(fake.embedRequests).toHaveLength(0);
  });

  it("refuses an agent model that is not chat and a decision model that is not decision", async () => {
    const { agent, promptId, kb, chatModelId, embedModelId, embedModel, decideModelId } = await arrange();
    const kbId = await kb('Product docs');

    const wrongModel = await agent.post('/api/v1/agents').send({ name: 'A', promptId, modelId: embedModelId }).expect(400);
    expect(wrongModel.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(wrongModel.body.error.message).toContain(`"${embedModel}"`);
    expect(wrongModel.body.error.message).toContain('set its kind to Chat');

    const wrongDecider = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: chatModelId }] })
      .expect(400);
    expect(wrongDecider.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(wrongDecider.body.error.message).toContain('set its kind to Decision');
    expect(fake.decisionRequests).toHaveLength(0);

    const ok = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, modelId: chatModelId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: decideModelId }] })
      .expect(201);
    expect((await agent.patch(`/api/v1/agents/${ok.body.id}`).send({ modelId: embedModelId }).expect(400)).body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(
      (await agent.patch(`/api/v1/agents/${ok.body.id}`).send({ knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: embedModelId }] }).expect(400)).body
        .error.code,
    ).toBe('MODEL_KIND_MISMATCH');

    const search = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'x', deciderModelId: chatModelId }).expect(400);
    expect(search.body.error.code).toBe('MODEL_KIND_MISMATCH');
  });

  it('refuses to change the kind of a model away from what it is used as', async () => {
    const { agent, promptId, kb, chatModelId, embedModelId, decideModelId } = await arrange();
    const kbId = await kb('Product docs');
    await agent
      .post('/api/v1/agents')
      .send({ name: 'Bot', promptId, modelId: chatModelId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: decideModelId }] })
      .expect(201);

    const emb = await agent.patch(`/api/v1/gateway/models/${embedModelId}`).send({ kind: 'chat' }).expect(409);
    expect(emb.body.error.code).toBe('MODEL_KIND_IN_USE');
    expect(emb.body.error.message).toContain('Product docs');
    expect((await agent.patch(`/api/v1/gateway/models/${decideModelId}`).send({ kind: 'chat' }).expect(409)).body.error.message).toContain('Bot');
    expect((await agent.patch(`/api/v1/gateway/models/${chatModelId}`).send({ kind: 'embedding' }).expect(409)).body.error.code).toBe('MODEL_KIND_IN_USE');

    // Same kind, or a model nothing uses, goes through.
    await agent.patch(`/api/v1/gateway/models/${embedModelId}`).send({ kind: 'embedding', publicName: `emb-${randomUUID().slice(0, 6)}` }).expect(200);
    expect((await prisma.gatewayModel.findUniqueOrThrow({ where: { id: embedModelId } })).kind).toBe('embedding');
  });
});

describe('fallbacks and chat completions keep to one kind', () => {
  it('refuses a fallback of another kind on create and edit, and a kind change that splits a chain', async () => {
    const { agent, chatModel, chatModelId, embedModelId, embedModel } = await arrange();
    const { rerankModelId } = await registerFakeReranker(agent, fake);
    const conn = (await agent.get(`/api/v1/gateway/models/${chatModelId}`).expect(200)).body.credentialId as string;

    const created = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'c2', upstreamModel: 'fake-chat', credentialId: conn, fallbackModelIds: [embedModelId] })
      .expect(400);
    expect(created.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(created.body.error.message).toContain(`"${embedModel}"`);
    expect(created.body.error.message).toContain('set its kind to Chat');

    const patched = await agent.patch(`/api/v1/gateway/models/${chatModelId}`).send({ fallbackModelIds: [rerankModelId] }).expect(400);
    expect(patched.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect((await prisma.gatewayModelFallback.count({ where: { modelId: chatModelId } }))).toBe(0);

    // Same kind is fine; then neither end of the chain may change kind on its own.
    const backup = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: `backup-${randomUUID().slice(0, 6)}`, upstreamModel: 'fake-chat', credentialId: conn })
      .expect(201);
    await agent.patch(`/api/v1/gateway/models/${chatModelId}`).send({ fallbackModelIds: [backup.body.id] }).expect(200);

    const fallbackKind = await agent.patch(`/api/v1/gateway/models/${backup.body.id}`).send({ kind: 'decision' }).expect(409);
    expect(fallbackKind.body.error.code).toBe('MODEL_KIND_IN_USE');
    expect(fallbackKind.body.error.message).toContain(`"${chatModel}"`);

    const primaryKind = await agent.patch(`/api/v1/gateway/models/${chatModelId}`).send({ kind: 'decision' }).expect(400);
    expect(primaryKind.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect((await prisma.gatewayModel.findUniqueOrThrow({ where: { id: chatModelId } })).kind).toBe('chat');
  });

  it('answers 400 MODEL_KIND_MISMATCH for a model that is not chat, streamed or not, before any provider call', async () => {
    const { agent, embedModel, decideModel } = await arrange();
    const { rerankModel } = await registerFakeReranker(agent, fake);
    const messages = [{ role: 'user', content: 'hi' }];

    for (const model of [rerankModel, embedModel, decideModel]) {
      for (const stream of [false, true]) {
        const res = await agent.post('/api/v1/gateway/chat/completions').send({ model, messages, stream }).expect(400);
        expect(res.body.error.code).toBe('MODEL_KIND_MISMATCH');
        expect(res.body.error.message).toContain(`"${model}"`);
        expect(res.body.error.message).toContain('set its kind to Chat');
      }
    }
    expect(fake.chatRequests).toHaveLength(0);
    expect(fake.rerankRequests).toHaveLength(0);
  });
});
