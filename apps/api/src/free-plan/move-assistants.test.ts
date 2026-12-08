import { randomUUID } from 'node:crypto';
import request from 'supertest';
import prisma from '../shared/db/client';
import { createApp } from '../../app';
import { addUserToTeam, authHeaders, authedAgent, createPromptWithVersion, startFakeProvider, type FakeProvider } from '../test-utils';
import { shutdownSqlPool } from '../knowledge/tables';
import { processKbIngest } from '../knowledge/ingest/ingest.processor';

const app = createApp();
let fake: FakeProvider;

const FREE_PLAN_VARS = ['PLATFORM_OPENROUTER_API_KEY', 'FREE_PLAN_BASE_URL', 'FREE_PLAN_CHAT_MODEL', 'FREE_PLAN_ANSWERS_PER_MONTH'] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => {
  fake.reset();
  saved = Object.fromEntries(FREE_PLAN_VARS.map((v) => [v, process.env[v]]));
  for (const v of FREE_PLAN_VARS) delete process.env[v];
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
});
afterEach(() => {
  for (const v of FREE_PLAN_VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

type Agent = Awaited<ReturnType<typeof authedAgent>>['agent'];

/** The team's own key on the fake, verified the way the dashboard does it: a chat model, then Test. */
async function verifiedConnection(agent: Agent, ownModelName = `own-${randomUUID().slice(0, 8)}`): Promise<string> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai_compatible', label: 'Mine', apiKey: 'sk-mine-0000000AB12', config: { base_url: fake.baseUrl } })
    .expect(201);
  await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'chat', publicName: ownModelName, upstreamModel: 'fake-chat', credentialId: conn.body.id, inputPricePerM: 1, outputPricePerM: 1 })
    .expect(201);
  const verified = await agent.post(`/api/v1/gateway/connections/${conn.body.id}/verify`).expect(200);
  expect(verified.body.verified).toBe(true);
  return conn.body.id as string;
}

/**
 * Two agents on the free chat model, one through its own field and one through its prompt
 * version's default model, and a third on the team's own model.
 */
async function arrange(agent: Agent) {
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; publicName: string; managed: boolean; kind: string }>;
  const freeChat = models.find((m) => m.managed && m.kind === 'chat')!;
  const own = models.find((m) => !m.managed && m.kind === 'chat');

  const plainPrompt = await createPromptWithVersion(agent, { name: `p-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Be brief.' }] });
  const boundPrompt = await createPromptWithVersion(agent, {
    name: `b-${randomUUID().slice(0, 8)}`,
    messages: [{ role: 'system', content: 'Be brief.' }],
    model: freeChat.publicName,
  });
  const onField = await agent.post('/api/v1/agents').send({ name: 'On its field', promptId: plainPrompt, modelId: freeChat.id }).expect(201);
  const viaPrompt = await agent.post('/api/v1/agents').send({ name: 'Via the prompt', promptId: boundPrompt }).expect(201);
  const onOwn = own
    ? await agent.post('/api/v1/agents').send({ name: 'On its own model', promptId: plainPrompt, modelId: own.id }).expect(201)
    : null;
  return { freeChat, boundPrompt, onField: onField.body.id as string, viaPrompt: viaPrompt.body.id as string, onOwn: onOwn?.body.id as string | undefined, ownModelId: own?.id };
}

describe('POST /api/v1/plan/move-assistants', () => {
  it('moves the agent on its field and the agent via its prompt; the prompt is unchanged', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const a = await arrange(agent);

    const before = await agent.get('/api/v1/plan').expect(200);
    expect(before.body.plan).toBe('own_key');
    expect(before.body.agentsOnFreeModel).toBe(2);

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.model).toEqual({ id: expect.any(String), publicName: 'fake-chat', upstreamModel: 'fake-chat' });
    expect([...res.body.movedAgentIds].sort()).toEqual([a.onField, a.viaPrompt].sort());

    const model = (await agent.get(`/api/v1/gateway/models/${res.body.model.id}`).expect(200)).body;
    expect(model).toMatchObject({ kind: 'chat', credentialId: connectionId, managed: false });
    for (const id of [a.onField, a.viaPrompt]) {
      const got = (await agent.get(`/api/v1/agents/${id}`).expect(200)).body;
      expect(got.modelId).toBe(res.body.model.id);
    }
    const untouched = (await agent.get(`/api/v1/agents/${a.onOwn}`).expect(200)).body;
    expect(untouched.modelId).toBe(a.ownModelId);

    // The prompt still names the free model as its default; only the agent changed.
    const version = await prisma.promptVersion.findFirstOrThrow({ where: { promptId: a.boundPrompt } });
    expect(version.modelId).toBe(a.freeChat.id);

    const after = await agent.get('/api/v1/plan').expect(200);
    expect(after.body.agentsOnFreeModel).toBe(0);

    // A run now goes to the team's own key and is not a free answer.
    fake.reset();
    await agent.post(`/api/v1/agents/${a.viaPrompt}/runs`).set('x-acrux-source', 'dashboard').send({ message: 'hi', newConversation: true }).expect(200);
    expect(fake.chatRequests.at(-1)?.model).toBe('fake-chat');
    expect((await agent.get('/api/v1/plan').expect(200)).body.usage.answersThisMonth).toBe(0);
  });

  it('adds a number to the model name when the team already uses it', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent, 'fake-chat');
    await arrange(agent);
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.model.publicName).toBe('fake-chat-2');
  });

  it('refuses a key that has not passed its test, and moves nothing', async () => {
    const { agent } = await authedAgent(app);
    const conn = await agent
      .post('/api/v1/gateway/connections')
      .send({ provider: 'openai_compatible', label: 'Untested', apiKey: 'sk-mine-0000000CD34', config: { base_url: fake.baseUrl } })
      .expect(201);
    const a = await arrange(agent);
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId: conn.body.id, upstreamModel: 'fake-chat' }).expect(409);
    expect(res.body.error.code).toBe('CONNECTION_NOT_VERIFIED');
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect(await prisma.gatewayModel.count({ where: { credentialId: conn.body.id } })).toBe(0);
  });

  it("refuses another team's connection with 404, and moves nothing", async () => {
    const other = await authedAgent(app);
    const theirs = await verifiedConnection(other.agent);
    const { agent } = await authedAgent(app);
    const a = await arrange(agent);

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId: theirs, upstreamModel: 'fake-chat' }).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect(await prisma.gatewayModel.count({ where: { credentialId: theirs } })).toBe(1);
  });

  it('refuses the free models\' own connection', async () => {
    const { agent, teamId } = await authedAgent(app);
    await arrange(agent);
    const managed = await prisma.providerConnection.findFirstOrThrow({ where: { teamId, managed: true } });
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId: managed.id, upstreamModel: 'fake-chat' }).expect(403);
    expect(res.body.error.code).toBe('MANAGED_READ_ONLY');
  });

  it('refuses when no agent uses the free model, so a second click makes no second model', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    await arrange(agent);
    await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    const again = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(409);
    expect(again.body.error.code).toBe('NOTHING_TO_MOVE');
    expect(await prisma.gatewayModel.count({ where: { credentialId: connectionId, upstreamModel: 'fake-chat' } })).toBe(2);
  });

  it('is for owners and admins, and checks the body', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    await arrange(agent);
    const editor = await addUserToTeam(app, teamId, 'editor');
    await request(app).post('/api/v1/plan/move-assistants').set(authHeaders(editor)).send({ connectionId, upstreamModel: 'fake-chat' }).expect(403);
    await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: '' }).expect(400);
    await agent.post('/api/v1/plan/move-assistants').send({ connectionId: randomUUID(), upstreamModel: 'fake-chat' }).expect(404);
    await request(app).post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(401);
  });

  it('refuses a model the provider\'s list does not have, and moves nothing', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const a = await arrange(agent);
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'no-such-model' }).expect(400);
    expect(res.body.error).toEqual({ code: 'MODEL_NOT_FOUND', message: 'That model is not on this key. Pick one from the list.' });
    expect(await prisma.gatewayModel.count({ where: { credentialId: connectionId, upstreamModel: 'no-such-model' } })).toBe(0);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect((await agent.get('/api/v1/plan').expect(200)).body.agentsOnFreeModel).toBe(2);
  });

  it('with no model list, a model that fails its test call is deleted and no agent moves', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const a = await arrange(agent);
    fake.onModels(() => ({ status: 404, body: { error: { message: 'no list here' } } }));
    fake.onChat((req) => (req.model === 'ghost-model' ? { status: 404, body: { error: { message: 'Model ghost-model does not exist' } } } : { content: 'ok' }));

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'ghost-model' }).expect(400);
    expect(res.body.error.code).toBe('MODEL_TEST_FAILED');
    expect(res.body.error.message).toMatch(/^That model did not answer a test call: .*404/);
    expect(await prisma.gatewayModel.count({ where: { credentialId: connectionId, upstreamModel: 'ghost-model' } })).toBe(0);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect((await agent.get('/api/v1/plan').expect(200)).body.agentsOnFreeModel).toBe(2);
  });

  it('a failure after the model is made (a key that no longer decrypts) deletes the model, and no agent moves', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const a = await arrange(agent);
    // Stored under an old GATEWAY_ENCRYPTION_KEY, say: the list call reports it, the test call throws.
    await prisma.providerConnection.update({ where: { id: connectionId }, data: { secretCiphertext: Buffer.alloc(48, 7), updatedAt: new Date() } });

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' });
    expect(res.status).toBe(409);
    expect(await prisma.gatewayModel.count({ where: { credentialId: connectionId, upstreamModel: 'fake-chat', publicName: { startsWith: 'fake-chat' } } })).toBe(0);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect((await agent.get('/api/v1/plan').expect(200)).body.agentsOnFreeModel).toBe(2);
  });

  it('an empty model list does not refuse the model: its test call decides', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    await arrange(agent);
    fake.reset();
    fake.onModels(() => ({ status: 200, body: { object: 'list', data: [] } }));

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'unlisted-but-real' }).expect(200);
    expect(res.body.movedAgentIds).toHaveLength(2);
    expect(fake.chatRequests.map((r) => r.model)).toContain('unlisted-but-real');
  });

  it('with no model list, a model that answers its test call takes the agents', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    await arrange(agent);
    fake.reset();
    fake.onModels(() => ({ status: 404, body: { error: { message: 'no list here' } } }));

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'unlisted-but-real' }).expect(200);
    expect(res.body.movedAgentIds).toHaveLength(2);
    expect(fake.chatRequests.map((r) => r.model)).toContain('unlisted-but-real');
  });
});

/** A base on the free embedding model holding one indexed pushed page. */
async function freeBaseWithPage(agent: Agent, teamId: string, name = `kb-${randomUUID().slice(0, 8)}`): Promise<string> {
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; managed: boolean; kind: string }>;
  const freeEmbed = models.find((m) => m.managed && m.kind === 'embedding')!;
  const kb = await agent.post('/api/v1/knowledge-bases').send({ name, embeddingModelId: freeEmbed.id, chunkSize: 200, chunkOverlap: 0 }).expect(201);
  const doc = await agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .send({ sourceUrl: 'https://example.com/a', text: 'Opening hours are nine to five on weekdays and closed on Sunday.' })
    .expect(201);
  await processKbIngest({ teamId, documentId: doc.body.data[0].id });
  return kb.body.id as string;
}

/** A key of the team's own on a host the free models do not use, marked verified as a working key is. */
async function verifiedConnectionOnOtherHost(agent: Agent): Promise<string> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai', label: 'Elsewhere', apiKey: 'sk-else-0000000AB12', config: {} })
    .expect(201);
  await prisma.providerConnection.update({ where: { id: conn.body.id }, data: { verifiedAt: new Date() } });
  return conn.body.id as string;
}

describe('POST /api/v1/plan/move-assistants: knowledge bases', () => {
  it("on a key on the free models' host, bases on the free embedding model move to the same model on the key, with no re-index", async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    await arrange(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const before = await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId } });
    const chunks = await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } });
    expect(chunks).toBeGreaterThan(0);
    fake.reset();

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.movedKnowledgeBaseIds).toEqual([kbId]);
    expect(res.body.embeddingModel.upstreamModel).toBe('openai/text-embedding-3-small');
    const after = await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId }, include: { embeddingModel: true } });
    expect(after.embeddingModel!.credentialId).toBe(connectionId);
    expect(after.embeddingModel!.managed).toBe(false);
    expect(after.dimensions).toBe(before.dimensions);
    expect(await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } })).toBe(chunks);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.onFreeModel).toBe(false);
    expect((await agent.get('/api/v1/plan').expect(200)).body.basesOnFreeModel).toBe(0);
  });

  it('with no agent on the free model, bases still move and no chat model is made', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const chatModels = await prisma.gatewayModel.count({ where: { teamId, kind: 'chat' } });

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.model).toBeNull();
    expect(res.body.movedAgentIds).toEqual([]);
    expect(res.body.movedKnowledgeBaseIds).toEqual([kbId]);
    expect(await prisma.gatewayModel.count({ where: { teamId, kind: 'chat' } })).toBe(chatModels);
  });

  it('on another host, bases stay on the free model: with no assistant to move there is nothing to move', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedConnectionOnOtherHost(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const modelsBefore = await prisma.gatewayModel.count({ where: { teamId } });

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'gpt-4o-mini' }).expect(409);
    expect(res.body.error.code).toBe('NOTHING_TO_MOVE');
    expect(await prisma.gatewayModel.count({ where: { teamId } })).toBe(modelsBefore);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.onFreeModel).toBe(true);
  });

  it('a failed embedding test deletes both new models and moves nothing', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const a = await arrange(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const modelsBefore = await prisma.gatewayModel.count({ where: { teamId } });
    fake.onEmbed(() => ({ status: 402, body: { error: { message: 'out of credit' } } }));

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MODEL_TEST_FAILED');
    expect(res.body.error.message).toMatch(/^The embedding model openai\/text-embedding-3-small did not answer a test call: .*402/);
    expect(await prisma.gatewayModel.count({ where: { teamId } })).toBe(modelsBefore);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.onFreeModel).toBe(true);
  });

  it('with nothing on the free models, it refuses with NOTHING_TO_MOVE', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedConnection(agent);
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(409);
    expect(res.body.error.code).toBe('NOTHING_TO_MOVE');
  });
});

/** A key of the team's own on the fake, reached by another host name than the free models' (127.0.0.1, not localhost). */
async function verifiedFakeOnOtherHost(agent: Agent): Promise<string> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai_compatible', label: 'Other host', apiKey: 'sk-else-0000000EF56', config: { base_url: fake.baseUrl } })
    .expect(201);
  // The API refuses an IP base URL, so the other host name is written to the row directly.
  await prisma.providerConnection.update({
    where: { id: conn.body.id },
    data: { verifiedAt: new Date(), config: { base_url: fake.baseUrl.replace('localhost', '127.0.0.1') } },
  });
  return conn.body.id as string;
}

/** A 16-number vector, so a vector made after the move is told apart from the fake's default 32. */
const SIXTEEN = (): number[] => Array.from({ length: 16 }, (_, i) => (i === 0 ? 1 : 0.01));

describe('POST /api/v1/plan/move-assistants: re-indexing on a key of another provider', () => {
  it('with an embedding model, makes it on the key, deletes the old chunks, and the ingest job embeds the stored text on it', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const a = await arrange(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    expect(await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } })).toBeGreaterThan(0);
    fake.reset();
    fake.onEmbed(SIXTEEN);

    const res = await agent
      .post('/api/v1/plan/move-assistants')
      .send({ connectionId, upstreamModel: 'fake-chat', embeddingModel: 'fake-embed' })
      .expect(200);
    expect(res.body.movedAgentIds).toHaveLength(2);
    expect(res.body.embeddingModel).toEqual({ id: expect.any(String), publicName: 'fake-embed', upstreamModel: 'fake-embed' });
    expect(res.body.movedKnowledgeBaseIds).toEqual([kbId]);
    expect(res.body.reindexing).toBe(true);

    const kb = await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId }, include: { embeddingModel: true } });
    expect(kb.embeddingModel).toMatchObject({ credentialId: connectionId, managed: false, kind: 'embedding' });
    expect(kb.dimensions).toBe(16);
    expect(await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } })).toBe(0);
    const doc = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kbId } });
    expect(doc.status).toBe('pending');
    expect((await agent.get('/api/v1/plan').expect(200)).body.basesOnFreeModel).toBe(0);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(res.body.model.id);

    // The stored page text is embedded again on the new model; the page is not fetched again.
    await processKbIngest({ teamId, documentId: doc.id });
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('ready');
    const dims = await prisma.$queryRaw<Array<{ d: number }>>`SELECT vector_dims(embedding) AS d FROM knowledge_chunks WHERE knowledge_base_id = ${kbId}::uuid`;
    expect(dims.length).toBeGreaterThan(0);
    expect(dims.every((r) => r.d === 16)).toBe(true);
  });

  it('with only bases on the free model, an embedding model is enough to move', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const res = await agent
      .post('/api/v1/plan/move-assistants')
      .send({ connectionId, upstreamModel: 'fake-chat', embeddingModel: 'fake-embed' })
      .expect(200);
    expect(res.body.model).toBeNull();
    expect(res.body.movedKnowledgeBaseIds).toEqual([kbId]);
  });

  it('an embedding model that fails its test call deletes both new models and moves nothing', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const a = await arrange(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const chunks = await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } });
    const modelsBefore = await prisma.gatewayModel.count({ where: { teamId } });
    fake.onEmbed(() => ({ status: 404, body: { error: { message: 'model ghost-embed not found' } } }));

    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat', embeddingModel: 'ghost-embed' }).expect(400);
    expect(res.body.error.code).toBe('MODEL_TEST_FAILED');
    expect(res.body.error.message).toMatch(/^The embedding model ghost-embed did not answer a test call: .*404/);
    expect(await prisma.gatewayModel.count({ where: { teamId } })).toBe(modelsBefore);
    expect((await agent.get(`/api/v1/agents/${a.onField}`).expect(200)).body.modelId).toBe(a.freeChat.id);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.onFreeModel).toBe(true);
    expect(await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } })).toBe(chunks);
  });

  it('without an embedding model, moves the assistants and leaves the bases on the free model', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    await arrange(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const res = await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.movedAgentIds).toHaveLength(2);
    expect(res.body.movedKnowledgeBaseIds).toEqual([]);
    expect(res.body.reindexing).toBe(false);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.onFreeModel).toBe(true);
  });

  it('refuses an empty embedding model', async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat', embeddingModel: ' ' }).expect(400);
  });

  it('a page already being embedded on the free model when the move runs is stored with the new model', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const kbId = await freeBaseWithPage(agent, teamId);
    const doc = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kbId } });
    await prisma.knowledgeDocument.update({ where: { id: doc.id }, data: { status: 'pending' } });

    // The job's first embeddings call is on the free model; the move runs while it waits.
    let moved = false;
    fake.onEmbed(async (text) => {
      if (moved) return SIXTEEN();
      moved = true;
      await agent.post('/api/v1/plan/move-assistants').send({ connectionId, upstreamModel: 'fake-chat', embeddingModel: 'fake-embed' }).expect(200);
      return Array.from({ length: 32 }, (_, i) => (text.length + i) % 7);
    });
    await processKbIngest({ teamId, documentId: doc.id });

    const dims = await prisma.$queryRaw<Array<{ d: number }>>`SELECT vector_dims(embedding) AS d FROM knowledge_chunks WHERE knowledge_base_id = ${kbId}::uuid`;
    expect(dims.length).toBeGreaterThan(0);
    expect(dims.every((r) => r.d === 16)).toBe(true);
  });
});

describe('POST /api/v1/plan/test-embedding-model', () => {
  it('embeds one text through the key and reports the vector size, without making a model', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const modelsBefore = await prisma.gatewayModel.count({ where: { teamId } });
    fake.reset();
    const res = await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId, upstreamModel: 'fake-embed' }).expect(200);
    expect(res.body).toEqual({ ok: true, dimensions: 32 });
    expect(fake.embedRequests.at(-1)?.model).toBe('fake-embed');
    expect(await prisma.gatewayModel.count({ where: { teamId } })).toBe(modelsBefore);
  });

  it("returns the provider's error when the model does not embed", async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    fake.onEmbed(() => ({ status: 404, body: { error: { message: 'model ghost-embed not found' } } }));
    const res = await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId, upstreamModel: 'ghost-embed' }).expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/404/);
  });

  it("is for owners and admins on the team's own keys", async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const editor = await addUserToTeam(app, teamId, 'editor');
    await request(app).post('/api/v1/plan/test-embedding-model').set(authHeaders(editor)).send({ connectionId, upstreamModel: 'fake-embed' }).expect(403);
    await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId, upstreamModel: '' }).expect(400);
    await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId: randomUUID(), upstreamModel: 'fake-embed' }).expect(404);
    const other = await authedAgent(app);
    const theirs = await verifiedFakeOnOtherHost(other.agent);
    fake.reset();
    await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId: theirs, upstreamModel: 'fake-embed' }).expect(404);
    expect(fake.embedRequests).toHaveLength(0);
    const managed = await prisma.providerConnection.findFirstOrThrow({ where: { teamId, managed: true } });
    await agent.post('/api/v1/plan/test-embedding-model').send({ connectionId: managed.id, upstreamModel: 'fake-embed' }).expect(403);
  });
});

describe('POST /api/v1/plan/test-chat-model', () => {
  it('sends one chat message through the key and reports the answer time, without making a model', async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const modelsBefore = await prisma.gatewayModel.count({ where: { teamId } });
    fake.reset();
    const res = await agent.post('/api/v1/plan/test-chat-model').send({ connectionId, upstreamModel: 'fake-chat' }).expect(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.latencyMs).toBe('number');
    expect(fake.chatRequests).toHaveLength(1);
    expect(fake.chatRequests[0]?.model).toBe('fake-chat');
    expect(await prisma.gatewayModel.count({ where: { teamId } })).toBe(modelsBefore);
  });

  it("returns the provider's error when the model does not answer", async () => {
    const { agent } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    fake.onChat(() => ({ status: 404, body: { error: { message: 'model ghost-chat not found' } } }));
    const res = await agent.post('/api/v1/plan/test-chat-model').send({ connectionId, upstreamModel: 'ghost-chat' }).expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/404/);
  });

  it("is for owners and admins on the team's own keys", async () => {
    const { agent, teamId } = await authedAgent(app);
    const connectionId = await verifiedFakeOnOtherHost(agent);
    const editor = await addUserToTeam(app, teamId, 'editor');
    await request(app).post('/api/v1/plan/test-chat-model').set(authHeaders(editor)).send({ connectionId, upstreamModel: 'fake-chat' }).expect(403);
    await agent.post('/api/v1/plan/test-chat-model').send({ connectionId, upstreamModel: '' }).expect(400);
    await agent.post('/api/v1/plan/test-chat-model').send({ connectionId: randomUUID(), upstreamModel: 'fake-chat' }).expect(404);
    const other = await authedAgent(app);
    const theirs = await verifiedFakeOnOtherHost(other.agent);
    fake.reset();
    await agent.post('/api/v1/plan/test-chat-model').send({ connectionId: theirs, upstreamModel: 'fake-chat' }).expect(404);
    expect(fake.chatRequests).toHaveLength(0);
    const managed = await prisma.providerConnection.findFirstOrThrow({ where: { teamId, managed: true } });
    await agent.post('/api/v1/plan/test-chat-model').send({ connectionId: managed.id, upstreamModel: 'fake-chat' }).expect(403);
  });
});
