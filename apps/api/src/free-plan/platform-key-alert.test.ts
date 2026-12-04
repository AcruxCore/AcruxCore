import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import prisma from '../shared/db/client';
import { createApp } from '../../app';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { drainEmailQueue, getEmailQueue } from '../email/email.queue';
import { getMemoryTransport } from '../email/memory.transport';
import { __resetVisitorLimiter } from '../agents/embed/public/visitor-rate-limiter';

import { EmbeddingService } from '../gateway/embeddings/embedding.service';

const app = createApp();
const embeddings = new EmbeddingService();
let fake: FakeProvider;
let server: Server;
let base: string;

const VARS = ['PLATFORM_OPENROUTER_API_KEY', 'FREE_PLAN_BASE_URL'] as const;
let saved: Record<string, string | undefined> = {};
/** When the running test began; `email_log` rows from earlier tests and runs stay in the table. */
let testStart = new Date();

const alertRows = () => prisma.emailLog.count({ where: { type: 'platform_key_out_of_credit', createdAt: { gte: testStart } } });

const OUT_OF_CREDIT = { status: 402, body: { error: { message: 'Insufficient credits. Add more using https://openrouter.ai/credits' } } };
const PAUSED = 'Free models are paused for a short time; connecting your own key works now.';

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  testStart = new Date();
  await getEmailQueue().obliterate({ force: true });
  getMemoryTransport().reset();
  fake.reset();
  __resetVisitorLimiter();
  saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
  process.env.PLATFORM_OPENROUTER_API_KEY = 'sk-or-platform-test-KEY9';
  process.env.FREE_PLAN_BASE_URL = fake.baseUrl;
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(async () => {
  await getEmailQueue().obliterate({ force: true });
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await prisma.$disconnect();
});

async function arrange() {
  const authed = await authedAgent(app);
  const { agent } = authed;
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; publicName: string; managed: boolean }>;
  const freeChat = models.find((m) => m.publicName === 'free-chat' && m.managed)!;
  const promptId = await createPromptWithVersion(agent, { name: `free-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Be brief.' }] });
  const created = await agent.post('/api/v1/agents').send({ name: 'Shop bot', promptId, modelId: freeChat.id }).expect(201);
  fake.reset();
  return { ...authed, promptId, agentId: created.body.id as string };
}

type Agent = Awaited<ReturnType<typeof authedAgent>>['agent'];

function dashboardRun(agent: Agent, agentId: string) {
  return agent.post(`/api/v1/agents/${agentId}/runs`).set('x-acrux-source', 'dashboard').send({ message: 'hi', newConversation: true });
}

async function supportMail(): Promise<number> {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if ((await alertRows()) > 0) break;
  }
  return prisma.emailLog.count({ where: { type: 'platform_key_out_of_credit', toEmail: 'support@acruxcore.com', createdAt: { gte: testStart } } });
}

describe('free plan: platform key out of credit', () => {
  it('a 402 on the managed model pauses free models, and one email goes to the support inbox', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat(() => OUT_OF_CREDIT);

    const res = await dashboardRun(agent, agentId);

    // A run that fails in the model call is a finished run with status `failed`, not an HTTP error.
    expect(res.body.status).toBe('failed');
    expect(res.body.error).toEqual({ code: 'FREE_MODELS_PAUSED', message: PAUSED });
    // Not retried: 402 is not a passing failure.
    expect(fake.chatRequests).toHaveLength(1);
    expect(await supportMail()).toBe(1);
    await drainEmailQueue();
    const sent = getMemoryTransport().sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('support@acruxcore.com');
    expect(sent[0]!.subject).toBe('Free models are paused: the platform OpenRouter key is out of credit');
    expect(sent[0]!.text).toContain('402');
  });

  it('a streamed run on the managed model ends with the paused error, and one email goes out', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat(() => OUT_OF_CREDIT);

    const res = await agent
      .post(`/api/v1/agents/${agentId}/runs`)
      .set('x-acrux-source', 'dashboard')
      .send({ message: 'hi', newConversation: true, stream: true })
      .buffer(true)
      .parse((r, cb) => {
        let data = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (data += c));
        r.on('end', () => cb(null, data));
      });

    const text = res.body as string;
    // The stream carries no model output: it opens, then fails with the paused error.
    expect([...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])).toEqual(['run.started', 'run.failed']);
    expect(text).toContain(`"error":{"code":"FREE_MODELS_PAUSED","message":"${PAUSED}"}`);
    expect(fake.chatRequests).toHaveLength(1);
    expect(await supportMail()).toBe(1);
    await new Promise((r) => setTimeout(r, 500));
    expect(await alertRows()).toBe(1);
  });

  it('two failures in the same hour send one email', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat(() => OUT_OF_CREDIT);

    await dashboardRun(agent, agentId);
    await dashboardRun(agent, agentId);
    expect(await supportMail()).toBe(1);
    await new Promise((r) => setTimeout(r, 500));
    expect(await alertRows()).toBe(1);
  });

  it('a widget visitor sees the unavailable line', async () => {
    const { agent, agentId } = await arrange();
    const embed = await agent.put(`/api/v1/agents/${agentId}/embed`).send({ enabled: true, allowedDomains: ['shop.example.com'] }).expect(200);
    fake.onChat(() => OUT_OF_CREDIT);

    const res = await fetch(`${base}/api/v1/embed/${embed.body.publicId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://shop.example.com', 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
      body: JSON.stringify({ message: 'hello' }),
    });

    expect(await res.text()).toContain('This assistant is unavailable right now.');
  });

  it('a 402 on the managed embedding model is paused too', async () => {
    const { agent, teamId } = await arrange();
    const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; publicName: string; managed: boolean }>;
    const freeEmbedding = models.find((m) => m.publicName === 'free-embedding' && m.managed)!;
    fake.onEmbed(() => OUT_OF_CREDIT);

    await expect(embeddings.embed({ teamId, freeModelOrigin: 'indexing' }, freeEmbedding.id, ['hi'])).rejects.toMatchObject({
      statusCode: 503,
      code: 'FREE_MODELS_PAUSED',
    });
    expect(await supportMail()).toBe(1);
  });

  it("a team's own connection returning 402 is not paused and sends no email", async () => {
    const { agent, promptId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const ownAgent = await agent.post('/api/v1/agents').send({ name: 'Own bot', promptId, modelId: own.chatModelId }).expect(201);
    fake.onChat(() => OUT_OF_CREDIT);

    const res = await dashboardRun(agent, ownAgent.body.id);

    expect(res.body.error?.code).not.toBe('FREE_MODELS_PAUSED');
    await new Promise((r) => setTimeout(r, 500));
    expect(await alertRows()).toBe(0);
  });
});
