import { randomUUID } from 'node:crypto';
import request from 'supertest';
import prisma from '../shared/db/client';
import { createApp } from '../../app';
import { addUserToTeam, authHeaders, authedAgent, createPromptWithVersion, startFakeProvider, type FakeProvider } from '../test-utils';
import { shutdownSqlPool } from '../knowledge/tables';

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
