import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { shutdownSqlPool } from '../../knowledge/tables';
import {
  authedAgent,
  bindTool,
  createPromptWithVersion,
  createTool,
  registerFakeModels,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../test-utils';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;
const SALES = 'city,amount\nLahore,10\nLahore,15\nKarachi,7\n';

/** A team with a tables base named `sales` holding one CSV, and an agent on it. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ kind: 'tables', name: 'sales', description: 'Sales by city' })
    .expect(201);
  await authed.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .attach('files', Buffer.from(SALES), { filename: 'orders.csv', contentType: 'text/csv' })
    .expect(201);
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `sql-${Date.now()}`,
    messages: [{ role: 'system', content: 'Answer from the data.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Analyst', promptId, modelId: models.chatModelId, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  return { ...authed, kbId: kb.body.id as string, promptId, agentId: created.body.id as string };
}

async function arrangeDocs() {
  const authed = await authedAgent(app);
  const m = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ name: 'sales', description: 'Docs', embeddingModelId: m.embedModelId })
    .expect(201);
  const promptId = await createPromptWithVersion(authed.agent, { name: `docs-${Date.now()}`, messages: [{ role: 'system', content: 's' }] });
  return { agent: authed.agent, promptId, models: { kbId: kb.body.id as string } };
}

describe('query_<name> tool on a tables base', () => {
  it('offers the schema, runs the model SQL and hands back the computed rows, with a span', async () => {
    const { agent, agentId, kbId } = await arrange();
    fake.onChat((req) =>
      last(req).role === 'tool'
        ? { content: 'Lahore leads.' }
        : { toolCalls: [{ name: 'query_sales', arguments: { sql: 'SELECT city, sum(amount) AS total FROM orders GROUP BY city ORDER BY city' } }] },
    );

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Totals?' }).expect(200);
    expect(res.body.status).toBe('succeeded');

    // The fake records the tool definitions as sent; its type only names `name`.
    const def = (fake.chatRequests[0]!.tools as unknown as Array<{ function: { name: string; description: string; parameters: unknown } }>).find(
      (t) => t.function.name === 'query_sales',
    )!;
    expect(def.function.description).toMatch(/^Sales by city/);
    expect(def.function.description).toMatch(/Table orders \(3 rows\)/);
    expect(def.function.description).toMatch(/city .*amount /);
    expect(def.function.description).toContain('Sample rows:\n["Lahore",10]\n["Lahore",15]\n["Karachi",7]');
    expect(def.function.description).toMatch(/read-only SQL SELECT \(DuckDB dialect\)\. At most 200 rows/);
    expect(def.function.parameters).toMatchObject({ required: ['sql'] });

    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    const body = JSON.parse(String(toolMsg.content));
    expect(Object.keys(body).sort()).toEqual(['columns', 'rowCount', 'rows', 'truncated']);
    expect(body.rows.map((r: unknown[]) => [r[0], Number(r[1])])).toEqual([['Karachi', 7], ['Lahore', 25]]);
    expect(body).toMatchObject({ rowCount: 2, truncated: false });

    const span = await prisma.span.findFirstOrThrow({ where: { traceId: res.body.traceId, name: 'query sales' } });
    expect(span).toMatchObject({ kind: 'tool', status: 'ok' });
    expect(span.attributes).toMatchObject({ knowledgeBaseId: kbId, rowCount: 2, truncated: false });
    const payload = await prisma.spanPayload.findFirstOrThrow({ where: { spanId: span.id } });
    expect(JSON.stringify(payload)).toContain('GROUP BY city');
  });

  it('returns bad SQL to the model as {"error"} and the run still succeeds', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat((req) =>
      last(req).role === 'tool'
        ? { content: 'Sorry.' }
        : { toolCalls: [{ name: 'query_sales', arguments: { sql: 'SELECT nope FROM orders' } }] },
    );
    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'x' }).expect(200);
    expect(res.body.status).toBe('succeeded');
    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(JSON.parse(String(toolMsg.content))).toEqual({ error: expect.any(String) });
    const span = await prisma.span.findFirstOrThrow({ where: { traceId: res.body.traceId, name: 'query sales' } });
    expect(span.status).toBe('error');
    expect(span.attributes).toMatchObject({ error: expect.any(String) });
  });

  it('stores no payload on the span when capture is off', async () => {
    const { agent, agentId } = await arrange();
    await agent.put('/api/v1/traces/settings').send({ capturePayloads: false }).expect(200);
    fake.onChat((req) =>
      last(req).role === 'tool'
        ? { content: 'ok' }
        : { toolCalls: [{ name: 'query_sales', arguments: { sql: 'SELECT city FROM orders' } }] },
    );
    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'x' }).expect(200);
    const span = await prisma.span.findFirstOrThrow({ where: { traceId: res.body.traceId, name: 'query sales' } });
    expect(await prisma.spanPayload.count({ where: { spanId: span.id } })).toBe(0);
  });

  it('keeps the tool result valid JSON under the cap, dropping trailing rows and marking truncated', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat((req) =>
      last(req).role === 'tool'
        ? { content: 'ok' }
        : { toolCalls: [{ name: 'query_sales', arguments: { sql: "SELECT repeat('x', 500) AS blob, i FROM range(200) t(i)" } }] },
    );
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'x' }).expect(200);
    const content = String(fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!.content);
    expect(content.length).toBeLessThanOrEqual(20_000);
    const body = JSON.parse(content);
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.rows.length).toBeLessThan(200);
    expect(body).toMatchObject({ rowCount: 200, truncated: true });
  });

  it('accepts a documents base named sales beside a tool named query_sales', async () => {
    const { agent, promptId, models } = await arrangeDocs();
    await bindTool(agent, promptId, await createTool(agent, { name: 'query_sales', executor: { type: 'client' } }));
    await agent.post('/api/v1/agents').send({ name: 'Fine', promptId, knowledgeBases: [{ knowledgeBaseId: models.kbId }] }).expect(201);
  });

  it('refuses a tables base whose query_ name equals a bound tool, by kind', async () => {
    const { agent, promptId, kbId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'query_sales', executor: { type: 'client' } }));
    const res = await agent
      .post('/api/v1/agents')
      .send({ name: 'Clash', promptId, knowledgeBases: [{ knowledgeBaseId: kbId }] })
      .expect(409);
    expect(res.body.error.code).toBe('AGENT_TOOL_NAME_CLASH');
    expect(res.body.error.message).toMatch(/query_sales/);
  });
});

