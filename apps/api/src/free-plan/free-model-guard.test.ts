import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { processKbIngest } from '../knowledge/ingest/ingest.processor';
import { isTerminalCellFailure, processCell, processJudge } from '../evaluations/runs/processors';
import { getJudgeQueue } from '../evaluations/queue';
import { __resetVisitorLimiter } from '../agents/embed/public/visitor-rate-limiter';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

/** Every env var the free plan reads; each test's changes are undone after it. */
const FREE_PLAN_VARS = ['PLATFORM_OPENROUTER_API_KEY', 'FREE_PLAN_CHAT_MODEL', 'FREE_PLAN_EMBEDDING_MODEL', 'FREE_PLAN_BASE_URL'] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  fake.reset();
  __resetVisitorLimiter();
  saved = Object.fromEntries(FREE_PLAN_VARS.map((v) => [v, process.env[v]]));
  for (const v of FREE_PLAN_VARS) delete process.env[v];
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test-KEY9';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
});
afterEach(() => {
  for (const v of FREE_PLAN_VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await prisma.$disconnect();
});

const REFUSED = {
  code: 'FREE_MODEL_NOT_ALLOWED',
  message: 'Free models work only in the dashboard and the website widget. Click End limited quota in the dashboard and add your own key to call models from code.',
};
/** The 400 an evaluation save answers when it names the free chat model. */
const FREE_IN_EVALS = "'free-chat' is a free model, and free models cannot grade or run evaluations. Pick a model on your own provider key.";
/** The refusal a signed-in user whose email is not verified gets instead of {@link REFUSED}. */
const VERIFY_EMAIL = 'Verify your email address to use the free models.';
/** The indexing refusal for a team that already unlocked with a verified key of its own. */
const UNLOCKED_INDEXING =
  'This knowledge base uses the free embedding model, so only the dashboard can add to it. Add content from the dashboard, or use a knowledge base on an embedding model of your own.';
const READ_ONLY = { code: 'MANAGED_READ_ONLY', message: 'This is a free model we provide; it cannot be changed.' };
/** The managed chat model's default upstream: what the fake sees when free-chat is called. */
const FREE_UPSTREAM = 'deepseek/deepseek-v4-flash:floor';
const CHUNK = 'Refunds are possible within 30 days of the purchase.';
const SITE = 'https://shop.example.com';

/**
 * A signed-up team (free plan on) with a knowledge base on free-embedding holding one indexed
 * document, and an agent on free-chat that searches it.
 */
async function arrange() {
  const authed = await authedAgent(app);
  const { agent } = authed;
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; publicName: string; managed: boolean; credentialId: string }>;
  const freeChat = models.find((m) => m.publicName === 'free-chat' && m.managed)!;
  const freeEmbedding = models.find((m) => m.publicName === 'free-embedding' && m.managed)!;

  const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: freeEmbedding.id }).expect(201);
  const up = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'refunds.md', text: CHUNK }).expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: up.body.data[0].id } });
  expect(doc.status).toBe('ready');

  const promptId = await createPromptWithVersion(agent, {
    name: `free-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'You answer questions about the shop.' }],
  });
  const created = await agent
    .post('/api/v1/agents')
    .send({ name: 'Shop bot', promptId, modelId: freeChat.id, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  fake.reset();
  return { ...authed, freeChat, freeEmbedding, kbId: kb.body.id as string, agentId: created.body.id as string };
}

/** The model searches the base once, then answers with what the tool returned. */
function scriptSearchThenAnswer(): void {
  fake.onChat((req) => {
    const last = req.messages[req.messages.length - 1]!;
    return last.role === 'tool' ? { content: `From the docs: ${String(last.content)}` } : { toolCalls: [{ name: 'search_docs', arguments: { query: 'refund' } }] };
  });
}

async function personalApiKey(agent: Awaited<ReturnType<typeof authedAgent>>['agent']): Promise<string> {
  return (await agent.post('/api/v1/api-keys').send({ name: 'code' }).expect(201)).body.key as string;
}

describe('free models: who may call them', () => {
  it('dashboard session agent run on free-chat succeeds, its knowledge search included', async () => {
    const { agent, agentId } = await arrange();
    scriptSearchThenAnswer();

    const res = await agent
      .post(`/api/v1/agents/${agentId}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'Can I get a refund?', newConversation: true })
      .expect(200);

    expect(res.body).toMatchObject({ status: 'succeeded', source: 'dashboard' });
    expect(res.body.output).toContain('30 days');
    expect(fake.chatRequests.map((r) => r.model)).toEqual([FREE_UPSTREAM, FREE_UPSTREAM]);
    // The agent's knowledge tool embedded the query on free-embedding under the run's origin.
    expect(fake.embedRequests.map((r) => r.input)).toEqual([['refund']]);
  });

  it("an unverified user's dashboard run, search and upload on free models are refused, asking to verify the email", async () => {
    const { agent, agentId, kbId, userId } = await arrange();
    await prisma.user.update({ where: { id: userId }, data: { emailVerified: false } });

    const refused = [
      await agent.post(`/api/v1/agents/${agentId}/runs`).set('x-acrux-source', 'dashboard').send({ message: 'Can I get a refund?', newConversation: true }),
      await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'refund' }),
      await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'shipping.md', text: 'Shipping takes three days.' }),
    ];

    expect(refused.map((r) => [r.status, r.body.error])).toEqual(refused.map(() => [403, { code: 'FREE_MODEL_NOT_ALLOWED', message: VERIFY_EMAIL }]));
    // Without the dashboard header the run is not a dashboard run, so verifying would not help.
    const unlabelled = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Can I get a refund?', newConversation: true }).expect(403);
    expect(unlabelled.body.error).toEqual(REFUSED);
    expect(fake.chatRequests).toHaveLength(0);
    expect(fake.embedRequests).toHaveLength(0);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);
  });

  it('API-key agent run on free-chat is refused even with x-acrux-source: dashboard', async () => {
    const { agent, agentId } = await arrange();
    const apiKey = await personalApiKey(agent);
    const virtualKey = (await agent.post('/api/v1/gateway/keys').send({ name: 'app' }).expect(201)).body.key as string;

    for (const key of [apiKey, virtualKey]) {
      const res = await request(app)
        .post(`/api/v1/agents/${agentId}/runs`)
        .set('Authorization', `Bearer ${key}`)
        .set('x-acrux-source', 'dashboard')
        .send({ message: 'Can I get a refund?', newConversation: true })
        .expect(403);
      expect(res.body.error).toMatchObject(REFUSED);
    }
    expect(fake.chatRequests).toHaveLength(0);
    const runs = await prisma.agentRun.findMany({ where: { agentId } });
    expect(runs.every((r) => r.source === 'api')).toBe(true);
  });

  it("an unverified user's dashboard run on the team's own model is still labelled dashboard", async () => {
    const { agent, userId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const promptId = await createPromptWithVersion(agent, { name: `own-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Be brief.' }] });
    const created = await agent.post('/api/v1/agents').send({ name: 'Own bot', promptId, modelId: own.chatModelId }).expect(201);
    await prisma.user.update({ where: { id: userId }, data: { emailVerified: false } });

    const res = await agent
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'hi', newConversation: true })
      .expect(200);
    expect(res.body).toMatchObject({ status: 'succeeded', source: 'dashboard' });
  });

  it('an API-key run on a team model is labelled api even with x-acrux-source: dashboard', async () => {
    const { agent } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const promptId = await createPromptWithVersion(agent, { name: `own-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Be brief.' }] });
    const created = await agent.post('/api/v1/agents').send({ name: 'Own bot', promptId, modelId: own.chatModelId }).expect(201);
    const apiKey = await personalApiKey(agent);

    const res = await request(app)
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'hi', newConversation: true })
      .expect(200);
    expect(res.body).toMatchObject({ status: 'succeeded', source: 'api' });
  });

  it('virtual-key /gateway/chat/completions with model free-chat is refused', async () => {
    const { agent } = await arrange();
    const virtualKey = (await agent.post('/api/v1/gateway/keys').send({ name: 'app' }).expect(201)).body.key as string;

    for (const stream of [false, true]) {
      const res = await request(app)
        .post('/api/v1/gateway/chat/completions')
        .set('Authorization', `Bearer ${virtualKey}`)
        .send({ model: 'free-chat', messages: [{ role: 'user', content: 'hi' }], stream })
        .expect(403);
      expect(res.body.error).toMatchObject(REFUSED);
    }
    expect(fake.chatRequests).toHaveLength(0);
  });

  it('session /gateway/chat/completions (the playground) with free-chat is refused', async () => {
    const { agent } = await arrange();

    for (const stream of [false, true]) {
      const res = await agent
        .post('/api/v1/gateway/chat/completions')
        .set('x-acrux-source', 'dashboard')
        .send({ model: 'free-chat', messages: [{ role: 'user', content: 'hi' }], stream })
        .expect(403);
      expect(res.body.error).toMatchObject(REFUSED);
    }
    expect(fake.chatRequests).toHaveLength(0);
  });

  it('team model whose fallback is free-chat never calls it', async () => {
    const { agent, freeChat } = await arrange();
    const own = await registerFakeModels(agent, fake);
    // The API refuses a managed fallback now; this row stands for one made before that rule.
    await prisma.gatewayModelFallback.create({ data: { modelId: own.chatModelId, fallbackModelId: freeChat.id, position: 0 } });
    fake.onChat((req) => (req.model === 'fake-chat' ? { status: 500, body: { error: { message: 'primary down' } } } : { content: 'served by the fallback' }));

    const res = await agent.post('/api/v1/gateway/chat/completions').send({ model: own.chatModel, messages: [{ role: 'user', content: 'hi' }] });

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(res.body)).not.toContain('served by the fallback');
    expect(fake.chatRequests.length).toBeGreaterThan(0);
    expect(fake.chatRequests.filter((r) => r.model === FREE_UPSTREAM)).toHaveLength(0);
  });

  it('API-key POST /knowledge-bases/:id/search on a free-embedding base is refused', async () => {
    const { agent, kbId } = await arrange();
    const apiKey = await personalApiKey(agent);
    const virtualKey = (await agent.post('/api/v1/gateway/keys').send({ name: 'app' }).expect(201)).body.key as string;

    for (const key of [apiKey, virtualKey]) {
      const res = await request(app)
        .post(`/api/v1/knowledge-bases/${kbId}/search`)
        .set('Authorization', `Bearer ${key}`)
        .send({ query: 'refund' })
        .expect(403);
      expect(res.body.error).toMatchObject(REFUSED);
    }
    expect(fake.embedRequests).toHaveLength(0);
  });

  it('session search on the same base succeeds', async () => {
    const { agent, kbId } = await arrange();
    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'refund' }).expect(200);
    expect(res.body.data[0].content).toContain('30 days');
    expect(fake.embedRequests.map((r) => r.input)).toEqual([['refund']]);
  });

  it('widget message on a free agent succeeds, its knowledge search included', async () => {
    const { agent, agentId } = await arrange();
    const embed = await agent.put(`/api/v1/agents/${agentId}/embed`).send({ enabled: true, allowedDomains: ['shop.example.com'] }).expect(200);
    scriptSearchThenAnswer();

    const res = await fetch(`${base}/api/v1/embed/${embed.body.publicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: SITE, 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
      body: JSON.stringify({ message: 'Can I get a refund?' }),
    });
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(text).toContain('event: reply.completed');
    expect(text).toContain('30 days');
    expect(fake.chatRequests.map((r) => r.model)).toEqual([FREE_UPSTREAM, FREE_UPSTREAM]);
    expect(fake.embedRequests.map((r) => r.input)).toEqual([['refund']]);
    const runs = await prisma.agentRun.findMany({ where: { agentId } });
    expect(runs.map((r) => [r.source, r.status])).toEqual([['widget', 'succeeded']]);
  });

  it('eval cells and judges on free-chat fail once, recording FREE_MODEL_NOT_ALLOWED', async () => {
    const { agent, teamId, agentId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const dataset = (await agent.post('/api/v1/datasets').send({ name: 'questions' }).expect(201)).body;
    await agent.post(`/api/v1/datasets/${dataset.id}/examples`).send({ input: { message: 'Refund?' } }).expect(201);
    // Saved while the agent is on the team's own model; the agent is moved to free-chat after.
    await agent.patch(`/api/v1/agents/${agentId}`).send({ modelId: own.chatModelId }).expect(200);
    const exp = await agent.post('/api/v1/experiments').send({ dataset_id: dataset.id, agent_id: agentId, judge_model: own.chatModel }).expect(201);
    const started = await agent.post(`/api/v1/experiments/${exp.body.id}/runs`).expect(202);
    await getJudgeQueue().obliterate({ force: true });
    const freeChatId = (await prisma.gatewayModel.findFirstOrThrow({ where: { teamId, publicName: 'free-chat' } })).id;
    await agent.patch(`/api/v1/agents/${agentId}`).send({ modelId: freeChatId }).expect(200);
    const run = await prisma.experimentRun.findUniqueOrThrow({ where: { id: started.body.run_id } });
    const cell = (run.grid as unknown as Array<{ cellKey: string; variantLabel: string; model: string }>)[0]!;
    const example = (run.exampleSnapshot as unknown as Array<{ exampleId: string }>)[0]!;
    const promptId = await createPromptWithVersion(agent, { name: `cell-${randomUUID().slice(0, 8)}`, messages: [{ role: 'user', content: '{{ message }}' }] });
    const versionId = (await prisma.promptVersion.findFirstOrThrow({ where: { promptId } })).id;
    const result = await prisma.evalResult.create({
      data: { teamId, experimentRunId: run.id, datasetExampleId: example.exampleId, variantKind: 'agent', variantLabel: cell.variantLabel, model: cell.model, output: 'Within 30 days.' },
    });
    fake.reset();

    const failures = await Promise.all([
      processCell({ teamId, runId: run.id, cellKey: cell.cellKey, variantKind: 'agent', agentId, variantLabel: cell.variantLabel, model: cell.model, exampleId: example.exampleId, judgeModel: own.chatModel }).catch((e: Error) => e),
      processCell({ teamId, runId: run.id, cellKey: `${versionId}:free-chat`, variantKind: 'prompt', promptVersionId: versionId, variantLabel: 'v1', model: 'free-chat', exampleId: example.exampleId, judgeModel: own.chatModel }).catch((e: Error) => e),
      processJudge({ teamId, resultId: result.id, judgeModel: 'free-chat', criteria: 'Mentions 30 days.', overallFeedback: null }).catch((e: Error) => e),
    ]);

    for (const failure of failures) {
      // The worker writes `failure.message` as the cell's error, on the first attempt.
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(`FREE_MODEL_NOT_ALLOWED: ${REFUSED.message}`);
      expect(isTerminalCellFailure(1, 3, failure as Error)).toBe(true);
    }
    expect(fake.chatRequests).toHaveLength(0);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);
    await getJudgeQueue().obliterate({ force: true });
  });

  it('an experiment refuses free-chat as its judge or as a model to test, and stores nothing', async () => {
    const { agent, teamId, agentId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const dataset = (await agent.post('/api/v1/datasets').send({ name: 'questions' }).expect(201)).body;
    await agent.post(`/api/v1/datasets/${dataset.id}/examples`).send({ input: { message: 'Refund?' } }).expect(201);
    const promptId = await createPromptWithVersion(agent, { name: `exp-${randomUUID().slice(0, 8)}`, messages: [{ role: 'user', content: '{{ message }}' }] });
    const versionId = (await prisma.promptVersion.findFirstOrThrow({ where: { promptId } })).id;

    const bodies = [
      { dataset_id: dataset.id, agent_id: agentId, judge_model: 'free-chat' },
      { dataset_id: dataset.id, prompt_id: promptId, version_ids: [versionId], models: ['free-chat'], judge_model: own.chatModel },
      // An agent experiment tests the agent's own model, here free-chat.
      { dataset_id: dataset.id, agent_id: agentId, judge_model: own.chatModel },
    ];
    for (const body of bodies) {
      const res = await agent.post('/api/v1/experiments').send(body).expect(400);
      expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: FREE_IN_EVALS });
    }
    expect(await prisma.experiment.count({ where: { teamId } })).toBe(0);
  });

  it('managed calls carry provider.data_collection deny and our key; own-key calls carry the team key', async () => {
    const { agent, agentId, kbId } = await arrange();
    fake.onChat(() => ({ content: 'We open at nine.' }));
    await agent.post(`/api/v1/agents/${agentId}/runs`).set('x-acrux-source', 'dashboard').send({ message: 'When?', newConversation: true }).expect(200);
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'refund' }).expect(200);

    expect(fake.chatRequests).toHaveLength(1);
    expect(fake.chatRequests[0]!.provider).toEqual({ data_collection: 'deny' });
    expect(fake.embedRequests).toHaveLength(1);
    expect(fake.embedRequests[0]!.provider).toEqual({ data_collection: 'deny' });

    // Managed calls are sent with our platform key.
    expect(fake.chatAuthorizations).toEqual(['Bearer sk-or-platform-test-KEY9']);
    expect(fake.embedAuthorizations).toEqual(['Bearer sk-or-platform-test-KEY9']);

    // A team's own connection sends no such field, and its own key.
    fake.reset();
    const own = await registerFakeModels(agent, fake);
    fake.reset();
    await agent.post('/api/v1/gateway/chat/completions').send({ model: own.chatModel, messages: [{ role: 'user', content: 'hi' }] }).expect(200);
    await agent.post('/api/v1/knowledge-bases').send({ name: 'Own docs', embeddingModelId: own.embedModelId }).expect(201);
    expect(fake.chatRequests[0]).not.toHaveProperty('provider');
    expect(fake.chatAuthorizations).toEqual(['Bearer sk-fake-00000000000AB12']);
    expect(fake.embedAuthorizations).toEqual(['Bearer sk-fake-00000000000AB12']);
  });

  it('the managed connection cannot list its models and a managed model cannot be tested', async () => {
    const { agent, freeChat, freeEmbedding } = await arrange();
    const apiKey = await personalApiKey(agent);

    const list = await agent.get(`/api/v1/gateway/connections/${freeChat.credentialId}/models`).expect(403);
    expect(list.body.error).toMatchObject(READ_ONLY);
    for (const id of [freeChat.id, freeEmbedding.id]) {
      expect((await agent.post(`/api/v1/gateway/models/${id}/test`).expect(403)).body.error).toMatchObject(READ_ONLY);
      const byKey = await request(app).post(`/api/v1/gateway/models/${id}/test`).set('Authorization', `Bearer ${apiKey}`).expect(403);
      expect(byKey.body.error).toMatchObject(READ_ONLY);
    }
    await request(app).get(`/api/v1/gateway/connections/${freeChat.credentialId}/models`).set('Authorization', `Bearer ${apiKey}`).expect(403);
    expect(fake.chatRequests).toHaveLength(0);
    expect(fake.embedRequests).toHaveLength(0);
  });
});

describe('free models: indexing by API key', () => {
  it('an API-key upload to a free-embedding base is refused and stores nothing', async () => {
    const { agent, kbId } = await arrange();
    const apiKey = await personalApiKey(agent);

    const res = await request(app)
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .set('Authorization', `Bearer ${apiKey}`)
      .attach('files', Buffer.from('Shipping takes three days.'), 'shipping.md')
      .expect(403);

    expect(res.body.error).toMatchObject(REFUSED);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(1);
    expect(fake.embedRequests).toHaveLength(0);
  });

  it('the same upload from a dashboard session succeeds', async () => {
    const { agent, teamId, kbId } = await arrange();

    const res = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from('Shipping takes three days.'), 'shipping.md')
      .expect(201);
    await processKbIngest({ teamId, documentId: res.body.data[0].id });

    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId, status: 'ready' } })).toBe(2);
    expect(fake.embedRequests).toHaveLength(1);
  });

  it('creating a base on free-embedding with an API key is refused', async () => {
    const { agent, teamId, freeEmbedding } = await arrange();
    const apiKey = await personalApiKey(agent);

    const res = await request(app)
      .post('/api/v1/knowledge-bases')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ name: 'From code', embeddingModelId: freeEmbedding.id })
      .expect(403);

    expect(res.body.error).toMatchObject(REFUSED);
    expect(await prisma.knowledgeBase.count({ where: { teamId, name: 'From code' } })).toBe(0);
    expect(fake.embedRequests).toHaveLength(0);
  });

  it('push, chunk edit, re-ingest, reprocess, sitemap and crawl by API key are refused on a free-embedding base', async () => {
    const { agent, kbId } = await arrange();
    const apiKey = await personalApiKey(agent);
    const doc = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kbId } });
    const chunk = await prisma.knowledgeChunk.findFirstOrThrow({ where: { documentId: doc.id } });
    await agent.put(`/api/v1/knowledge-bases/${kbId}/sitemap`).send({ url: `${SITE}/sitemap.xml` }).expect(200);
    const byKey = (r: request.Test) => r.set('Authorization', `Bearer ${apiKey}`);

    const refused = [
      await byKey(request(app).post(`/api/v1/knowledge-bases/${kbId}/documents`)).send({ sourceUrl: `${SITE}/faq`, text: 'FAQ text' }),
      await byKey(request(app).patch(`/api/v1/knowledge-bases/${kbId}/documents/${doc.id}/chunks/${chunk.id}`)).send({ content: 'New chunk text' }),
      await byKey(request(app).patch(`/api/v1/knowledge-bases/${kbId}/documents/${doc.id}`)).send({ text: 'New document text' }),
      await byKey(request(app).patch(`/api/v1/knowledge-bases/${kbId}`)).send({ chunkSize: 300 }),
      await byKey(request(app).put(`/api/v1/knowledge-bases/${kbId}/sitemap`)).send({ url: `${SITE}/other-sitemap.xml` }),
      await byKey(request(app).post(`/api/v1/knowledge-bases/${kbId}/sitemap/crawl`)).send({}),
    ];
    await prisma.knowledgeDocument.update({ where: { id: doc.id }, data: { status: 'failed' } });
    refused.push(await byKey(request(app).post(`/api/v1/knowledge-bases/${kbId}/documents/${doc.id}/reprocess`)));

    expect(refused.map((r) => [r.status, r.body.error?.code])).toEqual(refused.map(() => [403, 'FREE_MODEL_NOT_ALLOWED']));
    expect(fake.embedRequests).toHaveLength(0);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(1);
    expect((await prisma.knowledgeChunk.findUniqueOrThrow({ where: { id: chunk.id } })).content).toBe(CHUNK);
    expect((await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId } })).chunkSize).not.toBe(300);
    expect((await prisma.knowledgeSitemap.findFirstOrThrow({ where: { knowledgeBaseId: kbId } })).urls).toEqual([`${SITE}/sitemap.xml`]);

    // What spends nothing on our key stays open to an API key: renaming the base.
    await byKey(request(app).patch(`/api/v1/knowledge-bases/${kbId}`)).send({ name: 'Renamed' }).expect(200);
  });

  it('an API-key push to a free-embedding base is refused with a message that fits the team: unlock on the free plan, the dashboard once unlocked', async () => {
    const { agent, kbId } = await arrange();
    const apiKey = await personalApiKey(agent);
    const push = () =>
      request(app)
        .post(`/api/v1/knowledge-bases/${kbId}/documents`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ sourceUrl: `${SITE}/faq`, text: 'FAQ text' })
        .expect(403);

    expect((await push()).body.error).toEqual(REFUSED);

    // The team connects a key of its own and it passes its test: plan own_key.
    await registerFakeModels(agent, fake);
    const own = (await prisma.providerConnection.findFirstOrThrow({ where: { teamId: (await agent.get('/api/v1/auth/me')).body.team.id, managed: false } })).id;
    expect((await agent.post(`/api/v1/gateway/connections/${own}/verify`).expect(200)).body.verified).toBe(true);
    expect((await agent.get('/api/v1/plan').expect(200)).body.plan).toBe('own_key');

    expect((await push()).body.error).toEqual({ code: 'FREE_MODEL_NOT_ALLOWED', message: UNLOCKED_INDEXING });
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(1);
    // Chat stays on the old wording: the chat refusal is not about indexing.
    const chat = await request(app).post('/api/v1/gateway/chat/completions').set('Authorization', `Bearer ${apiKey}`).send({ model: 'free-chat', messages: [{ role: 'user', content: 'hi' }] }).expect(403);
    expect(chat.body.error).toEqual(REFUSED);
  });

  it('an API-key rename that resends the same free-embedding model id is allowed and embeds nothing', async () => {
    const { agent, kbId, freeEmbedding } = await arrange();
    const apiKey = await personalApiKey(agent);
    const emptyKb = (await agent.post('/api/v1/knowledge-bases').send({ name: 'Empty', embeddingModelId: freeEmbedding.id }).expect(201)).body.id as string;
    fake.reset();

    for (const id of [kbId, emptyKb]) {
      const res = await request(app)
        .patch(`/api/v1/knowledge-bases/${id}`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ name: `new-${id.slice(0, 8)}`, embeddingModelId: freeEmbedding.id });
      expect([res.status, res.body.name]).toEqual([200, `new-${id.slice(0, 8)}`]);
    }
    expect(fake.embedRequests).toHaveLength(0);
  });
});

describe('free models: an agent moved to its own model keeps its knowledge base', () => {
  it("an API-key run of an agent on the team's own chat model searches its free-embedding base", async () => {
    const { agent, kbId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const promptId = await createPromptWithVersion(agent, { name: `own-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Answer from the docs.' }] });
    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'Own bot', promptId, modelId: own.chatModelId, knowledgeBases: [{ knowledgeBaseId: kbId }] })
      .expect(201);
    const apiKey = await personalApiKey(agent);
    fake.reset();
    scriptSearchThenAnswer();

    const res = await request(app)
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ message: 'Can I get a refund?', newConversation: true })
      .expect(200);

    expect(res.body).toMatchObject({ status: 'succeeded', source: 'api' });
    expect(res.body.output).toContain('30 days');
    expect(fake.embedRequests.map((r) => r.input)).toEqual([['refund']]);
    expect(fake.chatRequests.every((r) => r.model !== FREE_UPSTREAM)).toBe(true);
  });
});
