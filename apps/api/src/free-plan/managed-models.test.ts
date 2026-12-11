import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';

const app = createApp();
let fake: FakeProvider;

/** Every env var the free plan reads; each test's changes are undone after it. */
const FREE_PLAN_VARS = [
  'PLATFORM_OPENROUTER_API_KEY',
  'FREE_PLAN_CHAT_MODEL',
  'FREE_PLAN_EMBEDDING_MODEL',
  'FREE_PLAN_BASE_URL',
] as const;
let saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => {
  fake.reset();
  saved = Object.fromEntries(FREE_PLAN_VARS.map((v) => [v, process.env[v]]));
  for (const v of FREE_PLAN_VARS) delete process.env[v];
});
afterEach(() => {
  for (const v of FREE_PLAN_VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

const PLATFORM_KEY = 'sk-or-platform-test-KEY9';

/** Turns the free plan on, sending the platform key to the fake provider. */
function enableFreePlan(): void {
  process.env.PLATFORM_OPENROUTER_API_KEY = PLATFORM_KEY;
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
}

type Agent = Awaited<ReturnType<typeof authedAgent>>['agent'];

interface ModelRow {
  id: string;
  publicName: string;
  upstreamModel: string;
  kind: string;
  managed: boolean;
  credentialId: string;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
}

async function managedRows(agent: Agent) {
  const connections = (await agent.get('/api/v1/gateway/connections').expect(200)).body as Array<Record<string, unknown>>;
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as ModelRow[];
  return {
    connections: connections.filter((c) => c.managed === true),
    models: models.filter((m) => m.managed),
    allModels: models,
  };
}

describe('managed connection and models', () => {
  it('a new signup gets the managed connection and two models when the key is set', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    const { connections, models } = await managedRows(agent);

    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({ provider: 'openai_compatible', label: 'Free models', keyLastFour: 'free', managed: true });
    const chat = models.find((m) => m.kind === 'chat')!;
    const embed = models.find((m) => m.kind === 'embedding')!;
    expect(models).toHaveLength(2);
    expect(chat).toMatchObject({
      publicName: 'free-chat',
      upstreamModel: 'deepseek/deepseek-v4-flash:floor',
      credentialId: connections[0]!.id,
      inputPricePerM: 0.09,
      outputPricePerM: 0.18,
    });
    expect(embed).toMatchObject({
      publicName: 'free-embedding',
      upstreamModel: 'openai/text-embedding-3-small',
      credentialId: connections[0]!.id,
      inputPricePerM: 0.02,
    });
  });

  it('a new signup gets nothing when the key is unset', async () => {
    const { agent, teamId } = await authedAgent(app);
    await agent.get('/api/v1/onboarding').expect(200);
    const { connections, models } = await managedRows(agent);
    expect(connections).toHaveLength(0);
    expect(models).toHaveLength(0);
    expect(await prisma.providerConnection.count({ where: { teamId } })).toBe(0);
  });

  it('ensure is idempotent and follows FREE_PLAN_CHAT_MODEL, never the embedding model', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    process.env.FREE_PLAN_CHAT_MODEL = 'deepseek/deepseek-v5';
    process.env.FREE_PLAN_EMBEDDING_MODEL = 'openai/text-embedding-3-large';
    await agent.get('/api/v1/onboarding').expect(200);
    await Promise.all([agent.get('/api/v1/onboarding').expect(200), agent.get('/api/v1/onboarding').expect(200)]);

    const { connections, models } = await managedRows(agent);
    expect(connections).toHaveLength(1);
    expect(models).toHaveLength(2);
    expect(models.find((m) => m.publicName === 'free-chat')!.upstreamModel).toBe('deepseek/deepseek-v5');
    // A new embedding model needs a re-index of every free base, so it is never switched in place.
    expect(models.find((m) => m.publicName === 'free-embedding')!.upstreamModel).toBe('openai/text-embedding-3-small');
  });

  it('an existing team gets the rows when the key is set later, beside its own "free-chat"', async () => {
    const { agent } = await authedAgent(app);
    const own = await registerFakeModels(agent, fake);
    // A model named before the name was reserved: the API refuses the rename now (400).
    await prisma.gatewayModel.update({ where: { id: own.chatModelId }, data: { publicName: 'free-chat' } });

    enableFreePlan();
    await agent.get('/api/v1/onboarding').expect(200);

    const { models, allModels } = await managedRows(agent);
    expect(models.map((m) => m.publicName).sort()).toEqual(['free-chat-2', 'free-embedding']);
    expect(allModels.find((m) => m.publicName === 'free-chat')).toMatchObject({ id: own.chatModelId, managed: false });
  });

  it('managed rows cannot be edited, deleted or used for a new model', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    const { connections, models } = await managedRows(agent);
    const connId = connections[0]!.id as string;
    const chat = models.find((m) => m.kind === 'chat')!;
    const readOnly = { code: 'MANAGED_READ_ONLY', message: 'This is a free model we provide; it cannot be changed.' };

    const patchConn = await agent.patch(`/api/v1/gateway/connections/${connId}`).send({ label: 'Mine now' }).expect(403);
    expect(patchConn.body.error).toMatchObject(readOnly);
    const rotate = await agent.patch(`/api/v1/gateway/connections/${connId}`).send({ apiKey: 'sk-steal-1234' }).expect(403);
    expect(rotate.body.error).toMatchObject(readOnly);
    expect((await agent.delete(`/api/v1/gateway/connections/${connId}`).expect(403)).body.error).toMatchObject(readOnly);
    expect((await agent.patch(`/api/v1/gateway/models/${chat.id}`).send({ upstreamModel: 'openai/gpt-5' }).expect(403)).body.error).toMatchObject(readOnly);
    expect((await agent.delete(`/api/v1/gateway/models/${chat.id}`).expect(403)).body.error).toMatchObject(readOnly);

    const onManaged = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'gpt-free', upstreamModel: 'openai/gpt-5', credentialId: connId })
      .expect(403);
    expect(onManaged.body.error).toMatchObject(readOnly);

    // Nor can a team's own model be moved onto the managed connection.
    const own = await registerFakeModels(agent, fake);
    await agent.patch(`/api/v1/gateway/models/${own.chatModelId}`).send({ credentialId: connId }).expect(403);

    const after = await managedRows(agent);
    expect(after.connections[0]).toMatchObject({ label: 'Free models', keyLastFour: 'free' });
    expect(after.models.find((m) => m.id === chat.id)!.upstreamModel).toBe('deepseek/deepseek-v4-flash:floor');
  });

  it('a managed model cannot be a fallback', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    const { models } = await managedRows(agent);
    const freeChat = models.find((m) => m.publicName === 'free-chat')!;
    const own = await registerFakeModels(agent, fake);

    const patched = await agent
      .patch(`/api/v1/gateway/models/${own.chatModelId}`)
      .send({ fallbackModelIds: [freeChat.id] })
      .expect(400);
    expect(patched.body.error.code).toBe('INVALID_FALLBACK');
    const created = await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'with-free-fallback', upstreamModel: 'fake-chat', credentialId: (await agent.get(`/api/v1/gateway/models/${own.chatModelId}`)).body.credentialId, fallbackModelIds: [freeChat.id] })
      .expect(400);
    expect(created.body.error.code).toBe('INVALID_FALLBACK');
  });

  it('a managed call uses the platform key, and fails 503 once the key is removed', async () => {
    enableFreePlan();
    process.env.FREE_PLAN_CHAT_MODEL = 'fake/free-chat-upstream';
    const { agent } = await authedAgent(app);
    const { models } = await managedRows(agent);
    const promptId = await createPromptWithVersion(agent, {
      name: `free-${Date.now()}`,
      messages: [{ role: 'system', content: 'You answer questions about the shop.' }],
    });
    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'Shop bot', promptId, modelId: models.find((m) => m.publicName === 'free-chat')!.id })
      .expect(201);
    fake.onChat(() => ({ content: 'We open at nine.' }));

    const ok = await agent
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'When do you open?', newConversation: true })
      .expect(200);
    expect(ok.body).toMatchObject({ status: 'succeeded', output: 'We open at nine.' });
    expect(fake.chatRequests.map((r) => r.model)).toEqual(['fake/free-chat-upstream']);

    delete process.env.PLATFORM_OPENROUTER_API_KEY;
    fake.reset();
    const failed = await agent
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'When do you open?', newConversation: true })
      .expect(200);
    expect(failed.body).toMatchObject({
      status: 'failed',
      error: { code: 'FREE_MODELS_UNAVAILABLE', message: 'Free models are not available on this server.' },
    });
    expect(fake.chatRequests).toHaveLength(0);
    // The plan endpoint agrees: no free models on this server now.
    expect((await agent.get('/api/v1/plan').expect(200)).body.plan).toBe('none');
  });

  it('a changed chat model and base URL reach the next call with no onboarding or setup call', async () => {
    // Seeded while the base URL points at a port that answers nothing.
    process.env.PLATFORM_OPENROUTER_API_KEY = PLATFORM_KEY;
    process.env.FREE_PLAN_BASE_URL = 'http://127.0.0.1:9/v1';
    const { agent } = await authedAgent(app);
    const { models } = await managedRows(agent);
    // The server's settings change; nothing calls onboarding or the website setup.
    process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
    process.env.FREE_PLAN_CHAT_MODEL = 'fake/next-free-chat';

    await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Site', embeddingModelId: models.find((m) => m.publicName === 'free-embedding')!.id })
      .expect(201);
    expect(fake.embedRequests).toHaveLength(1);

    const promptId = await createPromptWithVersion(agent, { name: `free-${Date.now()}`, messages: [{ role: 'system', content: 'Be brief.' }] });
    const created = await agent
      .post('/api/v1/agents')
      .send({ name: 'Shop bot', promptId, modelId: models.find((m) => m.publicName === 'free-chat')!.id })
      .expect(201);
    fake.onChat(() => ({ content: 'We open at nine.' }));
    const ok = await agent
      .post(`/api/v1/agents/${created.body.id}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'When do you open?', newConversation: true })
      .expect(200);
    expect(ok.body).toMatchObject({ status: 'succeeded', output: 'We open at nine.' });
    expect(fake.chatRequests.map((r) => r.model)).toEqual(['fake/next-free-chat']);
  });

  it('a knowledge base embeds with free-embedding through the platform key', async () => {
    enableFreePlan();
    const { agent } = await authedAgent(app);
    const { models } = await managedRows(agent);
    await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Site', embeddingModelId: models.find((m) => m.publicName === 'free-embedding')!.id })
      .expect(201);
    expect(fake.embedRequests.map((r) => r.model)).toEqual(['openai/text-embedding-3-small']);
  });

  it('GET /gateway/connections never returns a secret or last-four for the managed row other than "free"', async () => {
    enableFreePlan();
    const { agent, teamId } = await authedAgent(app);
    const list = (await agent.get('/api/v1/gateway/connections').expect(200)).body as Array<Record<string, unknown>>;
    const managed = list.find((c) => c.managed === true)!;
    const one = (await agent.get(`/api/v1/gateway/connections/${managed.id as string}`).expect(200)).body;

    for (const body of [managed, one]) {
      expect(body.keyLastFour).toBe('free');
      expect(body).not.toHaveProperty('secretCiphertext');
      expect(body).not.toHaveProperty('apiKey');
      expect(JSON.stringify(body)).not.toContain(PLATFORM_KEY);
      expect(JSON.stringify(body)).not.toContain(PLATFORM_KEY.slice(-4));
    }
    const row = await prisma.providerConnection.findFirstOrThrow({ where: { teamId, managed: true } });
    expect(row.secretCiphertext).toBeNull();
  });
});
