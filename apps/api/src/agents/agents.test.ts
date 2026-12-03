import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import {
  addUserToTeam,
  authHeaders,
  authedAgent,
  bindTool,
  createPromptWithVersion,
  createTool,
  registerFakeModels,
  registerFakeReranker,
  startFakeProvider,
  type FakeProvider,
} from '../test-utils';
import { kbToolName } from './kb-tool-name';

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
  const reranker = await registerFakeReranker(authed.agent, fake);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: 'support',
    messages: [{ role: 'system', content: 'You answer support questions.' }],
  });
  const kb = async (name: string) =>
    (await authed.agent.post('/api/v1/knowledge-bases').send({ name, description: `${name} docs`, embeddingModelId: models.embedModelId }).expect(201)).body.id as string;
  return { ...authed, ...models, ...reranker, promptId, kb };
}

describe('kbToolName', () => {
  it('slugs a base name into a tool name', () => {
    expect(kbToolName('Product docs')).toBe('search_product_docs');
    expect(kbToolName('  FAQ!! (v2) ')).toBe('search_faq_v2');
    expect(kbToolName('Ünïcode only')).toBe('search_n_code_only');
    expect(kbToolName('x'.repeat(80))).toHaveLength('search_'.length + 50);
    expect(kbToolName('!!!')).toBe('search_knowledge');
  });
});

describe('agents', () => {
  it('creates an agent with a knowledge base and reads it back with its tools', async () => {
    const { agent, promptId, kb, chatModelId, chatModel } = await arrange();
    const kbId = await kb('Product docs');
    const httpTool = await createTool(agent, {
      name: 'get_order',
      executor: { type: 'http', url: 'https://example.com/orders', method: 'GET' },
    });
    await bindTool(agent, promptId, httpTool);

    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'Support bot', description: 'Answers questions', promptId, modelId: chatModelId, knowledgeBases: [{ knowledgeBaseId: kbId, topK: 3 }] })
      .expect(201);

    expect(created.body).toMatchObject({
      name: 'Support bot',
      description: 'Answers questions',
      promptId,
      promptName: 'support',
      promptAlias: 'production',
      modelId: chatModelId,
      model: chatModel,
      maxSteps: 8,
      knowledgeBases: [{ id: kbId, name: 'Product docs', toolName: 'search_product_docs', topK: 3 }],
      tools: [{ name: 'get_order', executorType: 'http', versionNumber: 1 }],
      warnings: [],
    });

    const listed = await agent.get('/api/v1/agents').expect(200);
    expect(listed.body.data.map((a: { id: string }) => a.id)).toEqual([created.body.id]);
    await agent.get(`/api/v1/agents/${created.body.id}`).expect(200);
  });

  it('warns about a client tool the server cannot run', async () => {
    const { agent, promptId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'open_modal', executor: { type: 'client' } }));
    const created = await agent.post('/api/v1/agents').send({ name: 'A', promptId }).expect(201);
    expect(created.body.tools).toEqual([{ name: 'open_modal', executorType: 'client', versionNumber: 1 }]);
    expect(created.body.warnings).toHaveLength(1);
    expect(created.body.warnings[0]).toMatch(/open_modal/);
  });

  it('rejects knowledge bases whose tool names collide, with each other or with a bound tool', async () => {
    const { agent, promptId, kb } = await arrange();
    const a = await kb('FAQ');
    const b = await kb('faq!');
    const twins = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: a }, { knowledgeBaseId: b }] })
      .expect(409);
    expect(twins.body.error).toMatchObject({ code: 'AGENT_TOOL_NAME_CLASH' });
    expect(twins.body.error.message).toMatch(/search_faq/);

    await bindTool(agent, promptId, await createTool(agent, { name: 'search_faq', executor: { type: 'client' } }));
    const clash = await agent.post('/api/v1/agents').send({ name: 'B', promptId, knowledgeBases: [{ knowledgeBaseId: a }] }).expect(409);
    expect(clash.body.error.code).toBe('AGENT_TOOL_NAME_CLASH');
  });

  it('validates limits and ownership', async () => {
    const { agent, promptId, kb } = await arrange();
    const six = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => kb(n)));
    await agent.post('/api/v1/agents').send({ name: 'A', promptId, knowledgeBases: six.map((id) => ({ knowledgeBaseId: id })) }).expect(400);
    await agent.post('/api/v1/agents').send({ name: 'A', promptId, maxSteps: 30 }).expect(400);
    await agent.post('/api/v1/agents').send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: six[0], topK: 21 }] }).expect(400);
    await agent.post('/api/v1/agents').send({ name: 'A', promptId, promptAlias: 'nope' }).expect(404);

    const other = await arrange();
    await other.agent.post('/api/v1/agents').send({ name: 'A', promptId }).expect(404);
    await other.agent.post('/api/v1/agents').send({ name: 'A', promptId: other.promptId, knowledgeBases: [{ knowledgeBaseId: six[0] }] }).expect(404);

    await agent.post('/api/v1/agents').send({ name: 'Dup', promptId }).expect(201);
    const dup = await agent.post('/api/v1/agents').send({ name: 'Dup', promptId }).expect(409);
    expect(dup.body.error.code).toBe('AGENT_NAME_TAKEN');
  });

  it('keeps agent names unique when two requests create or rename at the same moment', async () => {
    const { agent, teamId, promptId } = await arrange();

    const created = await Promise.all([1, 2, 3, 4].map(() => agent.post('/api/v1/agents').send({ name: 'Twin', promptId })));

    expect(created.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    for (const r of created.filter((r) => r.status === 409)) expect(r.body.error.code).toBe('AGENT_NAME_TAKEN');
    expect(await prisma.agent.count({ where: { teamId, name: 'Twin', deletedAt: null } })).toBe(1);

    const a = await agent.post('/api/v1/agents').send({ name: 'Left', promptId }).expect(201);
    const b = await agent.post('/api/v1/agents').send({ name: 'Right', promptId }).expect(201);
    const renamed = await Promise.all([a, b].map((r) => agent.patch(`/api/v1/agents/${r.body.id}`).send({ name: 'Same' })));
    expect(renamed.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.agent.count({ where: { teamId, name: 'Same', deletedAt: null } })).toBe(1);
  });

  it("lets a deleted agent's name be used again", async () => {
    const { agent, promptId } = await arrange();
    const first = await agent.post('/api/v1/agents').send({ name: 'Reused', promptId }).expect(201);
    await agent.delete(`/api/v1/agents/${first.body.id}`).expect(204);
    await agent.post('/api/v1/agents').send({ name: 'Reused', promptId }).expect(201);
  });

  it('lets a viewer read only; patch replaces knowledge bases; delete hides the agent', async () => {
    const { agent, teamId, promptId, kb } = await arrange();
    const k1 = await kb('One');
    const k2 = await kb('Two');
    const created = await agent.post('/api/v1/agents').send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: k1 }] }).expect(201);
    const id = created.body.id;

    const viewer = await addUserToTeam(app, teamId, 'viewer');
    await request(app).get(`/api/v1/agents/${id}`).set(authHeaders(viewer)).expect(200);
    await request(app).post('/api/v1/agents').set(authHeaders(viewer)).send({ name: 'V', promptId }).expect(403);

    const patched = await agent
      .patch(`/api/v1/agents/${id}`)
      .send({ maxSteps: 3, knowledgeBases: [{ knowledgeBaseId: k2, topK: 7 }] })
      .expect(200);
    expect(patched.body).toMatchObject({ maxSteps: 3, knowledgeBases: [{ id: k2, topK: 7 }] });

    await agent.delete(`/api/v1/agents/${id}`).expect(204);
    await agent.get(`/api/v1/agents/${id}`).expect(404);
    expect((await agent.get('/api/v1/agents').expect(200)).body.data).toEqual([]);
  });

  it('a patch that only changes knowledge bases moves updatedAt forward', async () => {
    const { agent, promptId, kb } = await arrange();
    const k1 = await kb('One');
    const k2 = await kb('Two');
    const created = await agent.post('/api/v1/agents').send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: k1 }] }).expect(201);
    await new Promise((r) => setTimeout(r, 20));

    const patched = await agent.patch(`/api/v1/agents/${created.body.id}`).send({ knowledgeBases: [{ knowledgeBaseId: k2 }] }).expect(200);
    expect(patched.body.knowledgeBases).toMatchObject([{ id: k2 }]);
    expect(Date.parse(patched.body.updatedAt)).toBeGreaterThan(Date.parse(created.body.updatedAt));
    const stored = await prisma.agent.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.updatedAt.toISOString()).toBe(patched.body.updatedAt);
  });

  it('saves per-base query settings and returns them', async () => {
    const { agent, promptId, kb, decideModelId, decideModel, rerankModelId, rerankModel } = await arrange();
    const kbId = await kb('Product docs');
    const settings = { knowledgeBaseId: kbId, topK: 4, rerankModelId, deciderModelId: decideModelId, deciderThreshold: 0.7 };

    const created = await agent.post('/api/v1/agents').send({ name: 'A', promptId, knowledgeBases: [settings] }).expect(201);
    expect(created.body.knowledgeBases).toEqual([
      expect.objectContaining({
        id: kbId,
        topK: 4,
        rerankModelId,
        rerankModel,
        deciderModelId: decideModelId,
        deciderModel: decideModel,
        deciderThreshold: 0.7,
      }),
    ]);
    expect((await agent.get(`/api/v1/agents/${created.body.id}`).expect(200)).body.knowledgeBases[0]).toMatchObject({ rerankModelId, deciderThreshold: 0.7 });
    // The new decider and rerank models were each probed once, the reranker with one document.
    expect(fake.decisionRequests).toHaveLength(1);
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]!.documents).toHaveLength(1);

    // Defaults when a base is attached without settings.
    const plain = await agent.post('/api/v1/agents').send({ name: 'B', promptId, knowledgeBases: [{ knowledgeBaseId: kbId }] }).expect(201);
    expect(plain.body.knowledgeBases[0]).toMatchObject({
      topK: 5,
      rerankModelId: null,
      rerankModel: null,
      deciderModelId: null,
      deciderModel: null,
      deciderThreshold: 0.5,
    });

    // Re-sending the same decider and reranker probes neither again; changing another field keeps them.
    fake.reset();
    const patched = await agent
      .patch(`/api/v1/agents/${created.body.id}`)
      .send({ knowledgeBases: [{ ...settings, topK: 6 }] })
      .expect(200);
    expect(patched.body.knowledgeBases[0]).toMatchObject({ topK: 6, rerankModelId, deciderModelId: decideModelId });
    expect(fake.decisionRequests).toHaveLength(0);
    expect(fake.rerankRequests).toHaveLength(0);
    // An update that leaves the list alone leaves the settings alone.
    const renamed = await agent.patch(`/api/v1/agents/${created.body.id}`).send({ maxSteps: 2 }).expect(200);
    expect(renamed.body.knowledgeBases[0]).toMatchObject({ rerankModelId, deciderModelId: decideModelId });

    // Refusals.
    await agent.post('/api/v1/agents').send({ name: 'C', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, rerankModelId: 'jina-reranker-v3' }] }).expect(400);
    await agent.post('/api/v1/agents').send({ name: 'C', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderThreshold: 2 }] }).expect(400);
  });

  it('a rerank model must be a rerank model of the team, and is probed when new or changed', async () => {
    const { agent, promptId, kb, chatModelId, rerankModelId } = await arrange();
    const kbId = await kb('Product docs');
    const attach = (name: string, extra: Record<string, unknown>) =>
      agent.post('/api/v1/agents').send({ name, promptId, knowledgeBases: [{ knowledgeBaseId: kbId, ...extra }] });

    // A team with no rerank model of its own cannot set one: another team's is not found.
    const other = await arrange();
    expect((await attach('X', { rerankModelId: other.rerankModelId }).expect(404)).body.error.message).toContain('Rerank model');
    const wrongKind = await attach('X', { rerankModelId: chatModelId }).expect(400);
    expect(wrongKind.body.error.code).toBe('MODEL_KIND_MISMATCH');
    expect(wrongKind.body.error.message).toContain('set its kind to Rerank');
    expect(fake.rerankRequests).toHaveLength(0);

    // The probe failing refuses the save with the provider's message.
    fake.onRerank(null);
    const failed = await attach('X', { rerankModelId }).expect(400);
    expect(failed.body.error.code).toBe('RERANK_PROBE_FAILED');
    expect(failed.body.error.message).toContain('rerank backend down');
    expect((await agent.get('/api/v1/agents').expect(200)).body.data).toEqual([]);

    // A saved reranker is not probed again on re-send, but a changed one is.
    fake.reset();
    const created = await attach('A', { rerankModelId }).expect(201);
    const second = await registerFakeReranker(agent, fake, 'jina-reranker-v2-base-multilingual');
    fake.reset();
    fake.onRerank(null);
    await agent.patch(`/api/v1/agents/${created.body.id}`).send({ knowledgeBases: [{ knowledgeBaseId: kbId, rerankModelId, topK: 3 }] }).expect(200);
    const changed = await agent
      .patch(`/api/v1/agents/${created.body.id}`)
      .send({ knowledgeBases: [{ knowledgeBaseId: kbId, rerankModelId: second.rerankModelId }] })
      .expect(400);
    expect(changed.body.error.code).toBe('RERANK_PROBE_FAILED');
    expect(fake.rerankRequests).toHaveLength(1);
  });

  it('deleting the rerank model turns rerank off for the agent', async () => {
    const { agent, promptId, kb, rerankModelId } = await arrange();
    const kbId = await kb('Product docs');
    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, rerankModelId }] })
      .expect(201);

    await agent.delete(`/api/v1/gateway/models/${rerankModelId}`).expect(204);

    const after = await agent.get(`/api/v1/agents/${created.body.id}`).expect(200);
    expect(after.body.knowledgeBases[0]).toMatchObject({ rerankModelId: null, rerankModel: null });
    const row = await prisma.agentKnowledgeBase.findFirstOrThrow({ where: { agentId: created.body.id } });
    expect(row.rerankModelId).toBeNull();
  });

  it('refuses to change the kind of a model an attachment reranks with', async () => {
    const { agent, promptId, kb, rerankModelId } = await arrange();
    const kbId = await kb('Product docs');
    await agent.post('/api/v1/agents').send({ name: 'Ranker', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, rerankModelId }] }).expect(201);
    const res = await agent.patch(`/api/v1/gateway/models/${rerankModelId}`).send({ kind: 'chat' }).expect(409);
    expect(res.body.error.code).toBe('MODEL_KIND_IN_USE');
    expect(res.body.error.message).toContain('Ranker');
  });

  it('refuses a decider on a non-Decisions connection', async () => {
    const { agent, promptId, kb } = await arrange();
    const kbId = await kb('Product docs');
    const conn = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'anthropic', label: 'claude', apiKey: 'sk-ant-0000000000AB12', config: {} })
      .expect(201);
    const model = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'claude-x', upstreamModel: 'claude-x', credentialId: conn.body.id, kind: 'decision' })
      .expect(201);

    const res = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: model.body.id }] })
      .expect(400);
    expect(res.body.error.code).toBe('DECISIONS_UNSUPPORTED');
    expect((await agent.get('/api/v1/agents').expect(200)).body.data).toEqual([]);
  });

  it('deleting the decider model turns it off for the agent', async () => {
    const { agent, promptId, kb } = await arrange();
    const kbId = await kb('Product docs');
    const conn = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai_compatible', label: 'dec', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
      .expect(201);
    const model = await agent
      .post('/api/v1/gateway/models')
      .send({ publicName: 'decider-x', upstreamModel: 'typesafe/jev-1.14', credentialId: conn.body.id, kind: 'decision' })
      .expect(201);
    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'A', promptId, knowledgeBases: [{ knowledgeBaseId: kbId, deciderModelId: model.body.id }] })
      .expect(201);
    expect(created.body.knowledgeBases[0].deciderModelId).toBe(model.body.id);

    await agent.delete(`/api/v1/gateway/models/${model.body.id}`).expect(204);

    const after = await agent.get(`/api/v1/agents/${created.body.id}`).expect(200);
    expect(after.body.knowledgeBases[0]).toMatchObject({ deciderModelId: null, deciderModel: null });
    const row = await prisma.agentKnowledgeBase.findFirstOrThrow({ where: { agentId: created.body.id } });
    expect(row.deciderModelId).toBeNull();

    // The next search runs without the decider: no decision call, no decide stage.
    fake.decisionRequests.length = 0; // drop the probe made when the agent was saved
    const search = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'docs' }).expect(200);
    expect(search.body.stages.decide).toBeUndefined();
    expect(fake.decisionRequests).toHaveLength(0);
  });

  it('refuses rerank or decider on a tables base, but not a bare threshold', async () => {
    const { agent, teamId, promptId, decideModelId, rerankModelId } = await arrange();
    const tables = await prisma.knowledgeBase.create({ data: { teamId, name: `tbl-${Date.now()}`, kind: 'tables', dimensions: null } });
    const attach = (extra: Record<string, unknown>, name: string) =>
      agent.post('/api/v1/agents').send({ name, promptId, knowledgeBases: [{ knowledgeBaseId: tables.id, ...extra }] });

    expect((await attach({ rerankModelId }, 'R').expect(400)).body.error.code).toBe('KB_KIND_MISMATCH');
    expect((await attach({ deciderModelId: decideModelId }, 'D').expect(400)).body.error.code).toBe('KB_KIND_MISMATCH');
    await attach({ deciderThreshold: 0.8 }, 'T').expect(201);
    await attach({}, 'Plain').expect(201);
  });
});
