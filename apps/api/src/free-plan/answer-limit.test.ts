import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import prisma from '../shared/db/client';
import { createApp } from '../../app';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { drainEmailQueue, getEmailQueue } from '../email/email.queue';
import { getMemoryTransport } from '../email/memory.transport';
import { __resetVisitorLimiter } from '../agents/embed/public/visitor-rate-limiter';

const app = createApp();
let fake: FakeProvider;
let server: Server;
let base: string;

const FREE_PLAN_VARS = ['PLATFORM_OPENROUTER_API_KEY', 'FREE_PLAN_CHAT_MODEL', 'FREE_PLAN_EMBEDDING_MODEL', 'FREE_PLAN_BASE_URL', 'FREE_PLAN_ANSWERS_PER_MONTH'] as const;
let saved: Record<string, string | undefined> = {};

const UNAVAILABLE = 'This assistant is unavailable right now.';

beforeAll(async () => {
  fake = await startFakeProvider();
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await getEmailQueue().obliterate({ force: true });
  getMemoryTransport().reset();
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
  await getEmailQueue().obliterate({ force: true });
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await fake.close();
  await prisma.$disconnect();
});

/** A team on the free plan with a bare agent on free-chat and one on the team's own model. */
async function arrange(maxSteps?: number) {
  const authed = await authedAgent(app);
  const { agent } = authed;
  const models = (await agent.get('/api/v1/gateway/models').expect(200)).body as Array<{ id: string; publicName: string; managed: boolean }>;
  const freeChat = models.find((m) => m.publicName === 'free-chat' && m.managed)!;
  const promptId = await createPromptWithVersion(agent, { name: `free-${randomUUID().slice(0, 8)}`, messages: [{ role: 'system', content: 'Be brief.' }] });
  const created = await agent
    .post('/api/v1/agents')
    .send({ name: 'Shop bot', promptId, modelId: freeChat.id, ...(maxSteps ? { maxSteps } : {}) })
    .expect(201);
  fake.reset();
  return { ...authed, freeChat, promptId, agentId: created.body.id as string };
}

type Agent = Awaited<ReturnType<typeof authedAgent>>['agent'];

function dashboardRun(agent: Agent, agentId: string) {
  return agent.post(`/api/v1/agents/${agentId}/runs`).set('x-acrux-source', 'dashboard').send({ message: 'hi', newConversation: true });
}

function widgetMessage(publicId: string): Promise<Response> {
  return fetch(`${base}/api/v1/embed/${publicId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://shop.example.com', 'x-real-ip': '203.0.113.9', 'x-acrux-visitor': `v_${randomUUID().replace(/-/g, '')}` },
    body: JSON.stringify({ message: 'hello' }),
  });
}

describe('free plan: monthly answer limit', () => {
  it('the answer after the limit is refused', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '2';
    const { agent, agentId } = await arrange();

    await dashboardRun(agent, agentId).expect(200);
    await dashboardRun(agent, agentId).expect(200);
    const third = await dashboardRun(agent, agentId).expect(429);

    expect(third.body.error.code).toBe('FREE_PLAN_ANSWER_LIMIT');
    expect(third.body.error.message).toBe('Free plan: 2 answers a month, all used. End limited quota with your own key.');
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(2);
    expect(await prisma.agentRun.count({ where: { agentId, freeModel: true } })).toBe(2);
  });

  it('a widget visitor at the limit sees the unavailable line', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '1';
    const { agent, agentId } = await arrange();
    const embed = await agent.put(`/api/v1/agents/${agentId}/embed`).send({ enabled: true, allowedDomains: ['shop.example.com'] }).expect(200);
    await dashboardRun(agent, agentId).expect(200);

    const res = await widgetMessage(embed.body.publicId);

    // A refusal before the run is the widget's JSON error (it shows `message`), as for a spent
    // daily cap; `reply.failed` is only for a reply that failed after it began.
    expect(res.status).toBe(429);
    expect(JSON.parse(await res.text()).error).toEqual({ code: 'FREE_PLAN_ANSWER_LIMIT', message: UNAVAILABLE });
    expect(await prisma.agentRun.count({ where: { agentId, source: 'widget' } })).toBe(0);
  });

  it('with FREE_PLAN_ANSWERS_PER_MONTH=unlimited, no answer is refused', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = 'unlimited';
    const { agent, agentId, teamId } = await arrange();
    const now = new Date();
    // Far more answers this month than the default limit of 100.
    await prisma.agentRun.createMany({
      data: Array.from({ length: 150 }, () => ({ teamId, agentId, source: 'dashboard', input: {}, model: 'free-chat', status: 'succeeded', freeModel: true, startedAt: now, endedAt: now })),
    });

    const res = await dashboardRun(agent, agentId).expect(200);
    expect(res.body.status).toBe('succeeded');
    expect(await prisma.agentRun.count({ where: { agentId, freeModel: true } })).toBe(151);
  });

  it('a free run the provider fails still counts as one answer', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '1';
    const { agent, agentId } = await arrange();
    fake.onChat(() => ({ status: 500, body: { error: { message: 'upstream down' } } }));

    const failed = await dashboardRun(agent, agentId).expect(200);
    expect(failed.body.status).toBe('failed');
    expect((await prisma.agentRun.findMany({ where: { agentId } })).map((r) => [r.status, r.freeModel])).toEqual([['failed', true]]);

    fake.onChat(() => ({ content: 'ok' }));
    const next = await dashboardRun(agent, agentId).expect(429);
    // A limit of one reads in the singular.
    expect(next.body.error).toEqual({ code: 'FREE_PLAN_ANSWER_LIMIT', message: 'Free plan: 1 answer a month, all used. End limited quota with your own key.' });
  });

  it("last month's answers do not count", async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '1';
    const { agent, agentId, teamId } = await arrange();
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12));
    await prisma.agentRun.create({
      data: { teamId, agentId, source: 'dashboard', input: {}, model: 'free-chat', status: 'succeeded', freeModel: true, startedAt: lastMonth, endedAt: lastMonth },
    });

    const res = await dashboardRun(agent, agentId).expect(200);
    expect(res.body.status).toBe('succeeded');
  });

  it("an agent on the team's own model is not counted", async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '1';
    const { agent, promptId, agentId } = await arrange();
    const own = await registerFakeModels(agent, fake);
    const ownAgent = await agent.post('/api/v1/agents').send({ name: 'Own bot', promptId, modelId: own.chatModelId }).expect(201);

    await dashboardRun(agent, ownAgent.body.id).expect(200);
    await dashboardRun(agent, ownAgent.body.id).expect(200);
    expect(await prisma.agentRun.count({ where: { agentId: ownAgent.body.id, freeModel: false } })).toBe(2);

    // The free agent still has its one answer.
    await dashboardRun(agent, agentId).expect(200);
    await dashboardRun(agent, agentId).expect(429);
  });

  it('a free run stops at 8 steps', async () => {
    const { agent, agentId } = await arrange(20);
    fake.onChat(() => ({ toolCalls: [{ name: 'no_such_tool', arguments: {} }] }));

    const res = await dashboardRun(agent, agentId).expect(200);

    expect(res.body.status).toBe('max_steps');
    const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(run.stepCount).toBe(8);
    expect(await prisma.span.count({ where: { traceId: run.traceId!, kind: 'llm' } })).toBe(8);
    expect(fake.chatRequests).toHaveLength(8);
  });

  it('two concurrent runs at limit - 1 overshoot by at most one, and a later run is refused', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '3';
    const { agent, agentId } = await arrange();
    await dashboardRun(agent, agentId).expect(200);
    await dashboardRun(agent, agentId).expect(200);

    await Promise.all([dashboardRun(agent, agentId), dashboardRun(agent, agentId)]);

    const rows = await prisma.agentRun.count({ where: { agentId, freeModel: true } });
    expect(rows).toBeGreaterThanOrEqual(3);
    expect(rows).toBeLessThanOrEqual(4);
    await dashboardRun(agent, agentId).expect(429);
  });

  it('owners get one email at 80% and one at 100%', async () => {
    process.env.FREE_PLAN_ANSWERS_PER_MONTH = '5';
    const { agent, agentId, teamId } = await arrange();

    for (let i = 0; i < 5; i++) await dashboardRun(agent, agentId).expect(200);
    // The emails are queued after the run returns; give the fire-and-forget calls time to land.
    for (let i = 0; i < 50 && (await prisma.emailLog.count({ where: { teamId, type: 'free_plan_limit' } })) < 2; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await prisma.emailLog.count({ where: { teamId, type: 'free_plan_limit' } })).toBe(2);
    await drainEmailQueue();

    const sent = getMemoryTransport().sent();
    expect(sent).toHaveLength(2);
    expect(sent.map((m) => m.subject).sort()).toEqual(expect.arrayContaining([expect.stringContaining('4 of 5'), expect.stringContaining('5 of 5')]));
    expect(sent[0]!.text).toContain('/unlock');
  });
});
