import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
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
import { processKbIngest } from '../../knowledge/ingest/ingest.processor';
import { reapStaleAgentRuns } from './stale-agent-runs';
import { processStaleRunsJob } from '../../evaluations/runs/stale-runs.processor';
import { AgentRunner } from './agent-runner';
import { capConversationHistory, MAX_CONVERSATION_HISTORY_BYTES } from './history';
import { AgentRunsRepository } from './agent-runs.repository';
import { MAX_TOOL_RESULT_CHARS } from './agent-runs.types';

const app = createApp();
let fake: FakeProvider;
let toolServer: http.Server;
let toolUrl: string;
/** The raw body the HTTP tool answers with; each test sets its own. */
let toolBody = '{}';

beforeAll(async () => {
  fake = await startFakeProvider();
  toolServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': toolBody.startsWith('{') ? 'application/json' : 'text/plain' });
    res.end(toolBody);
  });
  await new Promise<void>((resolve) => toolServer.listen(0, resolve));
  toolUrl = `http://localhost:${(toolServer.address() as AddressInfo).port}/lookup`;
});
beforeEach(() => fake.reset());
afterAll(async () => {
  toolServer.closeAllConnections();
  await new Promise<void>((resolve) => toolServer.close(() => resolve()));
  await fake.close();
  await prisma.$disconnect();
});

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
  const up = await authed.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .send({ filename: 'refunds.md', text: 'Refunds within 30 days.' })
    .expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  const promptId = await createPromptWithVersion(authed.agent, { name: `hard-${Date.now()}`, messages: [{ role: 'system', content: 'Help.' }] });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Hardened', promptId, modelId: models.chatModelId, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  return { ...authed, promptId, agentId: created.body.id as string };
}

describe('agent runs always reach an end state', () => {
  it('finishes a run whose tool result holds a NUL character, which Postgres refuses to store', async () => {
    const { agent, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
    // Raw, not JSON-escaped: a text body carrying a literal NUL byte.
    toolBody = 'before\u0000after';
    fake.onChat((req) => (last(req).role === 'tool' ? { content: 'done' } : { toolCalls: [{ name: 'lookup', arguments: {} }] }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'look it up' }).expect(200);

    expect(res.body).toMatchObject({ status: 'succeeded', output: 'done' });
    const toolMessage = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(String(toolMessage.content)).not.toContain('\u0000');
    expect(await prisma.agentRun.count({ where: { agentId, status: 'running' } })).toBe(0);
  });

  it('fails a run left running by a crash, once it is well past the run deadline', async () => {
    const { agent, agentId } = await arrange();
    const done = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi' }).expect(200);
    const fresh = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi again' }).expect(200);
    // A process that dies mid-run leaves exactly this row behind; no API call can produce it.
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await prisma.agentRun.update({ where: { id: done.body.id }, data: { status: 'running', endedAt: null, startedAt: hourAgo } });
    await prisma.agentRun.update({ where: { id: fresh.body.id }, data: { status: 'running', endedAt: null } });

    expect(await reapStaleAgentRuns()).toBeGreaterThanOrEqual(1);

    const stale = await agent.get(`/api/v1/agents/${agentId}/runs/${done.body.id}`).expect(200);
    expect(stale.body).toMatchObject({ status: 'failed', error: { code: 'AGENT_RUN_ABANDONED' } });
    expect(stale.body.endedAt).toEqual(expect.any(String));
    // A run inside the deadline window may still be alive, so it is left alone.
    const live = await agent.get(`/api/v1/agents/${agentId}/runs/${fresh.body.id}`).expect(200);
    expect(live.body.status).toBe('running');
  });

  it('reaps abandoned runs in their own sweep job, apart from the eval run sweep', async () => {
    const { agent, agentId } = await arrange();
    const done = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi' }).expect(200);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await prisma.agentRun.update({ where: { id: done.body.id }, data: { status: 'running', endedAt: null, startedAt: hourAgo } });

    await processStaleRunsJob('reap-stale-agent-runs', {}, { staleMinutes: 60 });

    const stale = await agent.get(`/api/v1/agents/${agentId}/runs/${done.body.id}`).expect(200);
    expect(stale.body).toMatchObject({ status: 'failed', error: { code: 'AGENT_RUN_ABANDONED' } });
  });
});

describe('text Postgres cannot store', () => {
  it('finishes a run whose tool result is cut inside an emoji', async () => {
    const { agent, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
    // The cap keeps MAX_TOOL_RESULT_CHARS UTF-16 units: the last one kept is the emoji's first half.
    toolBody = `${'a'.repeat(MAX_TOOL_RESULT_CHARS - 1)}\u{1F600}${'b'.repeat(100)}`;
    fake.onChat((req) => (last(req).role === 'tool' ? { content: 'done' } : { toolCalls: [{ name: 'lookup', arguments: {} }] }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'look it up' }).expect(200);

    expect(res.body).toMatchObject({ status: 'succeeded', output: 'done', error: null });
    const row = await prisma.agentRun.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(JSON.stringify(row.messages)).toContain('truncated');
  });

  it('starts a conversation whose first message has an emoji across the 80-character title cut', async () => {
    const { agent, agentId } = await arrange();
    fake.onChat(() => ({ content: 'hello' }));

    const res = await agent
      .post(`/api/v1/agents/${agentId}/runs`)
      .send({ message: `${'a'.repeat(79)}\u{1F600} rest`, newConversation: true })
      .expect(200);

    expect(res.body.status).toBe('succeeded');
    const conv = await prisma.agentConversation.findUniqueOrThrow({ where: { id: res.body.conversationId } });
    expect(conv.title).toBe('a'.repeat(79));
  });

  it('refuses a message or variable holding a NUL or a lone surrogate with a 400, before any trace', async () => {
    const { agent, agentId, teamId } = await arrange();
    fake.onChat(() => ({ content: 'hello' }));
    const tracesBefore = await prisma.trace.count({ where: { teamId } });

    for (const body of [
      { message: 'hi\u0000there' },
      { message: 'hi \ud83d' },
      { message: 'hi', variables: { name: 'x\u0000y' } },
      { message: 'hi', variables: { nested: [{ name: '\udc00' }] } },
    ]) {
      const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.trace.count({ where: { teamId } })).toBe(tracesBefore);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);
  });
});

describe('the abandoned-run sweep', () => {
  it('finds running runs through an index, not a scan of every run ever made', async () => {
    // A test table is too small for the planner to prefer an index on its own, so scans are
    // priced out: a plan that still scans the table means no index can serve the sweep.
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      return tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
        EXPLAIN UPDATE agent_runs SET status = 'failed' WHERE status = 'running' AND started_at < ${new Date()}`;
    });
    const text = plan.map((r) => r['QUERY PLAN']).join('\n');
    expect(text).toContain('idx_agent_runs_running');
    expect(text).not.toContain('Seq Scan');
  });
});

describe('agent runs honour the team payload-capture setting', () => {
  it('stores no agent or retrieval payload when the team turned capture off', async () => {
    const { agent, agentId } = await arrange();
    await agent.put('/api/v1/traces/settings').send({ capturePayloads: false }).expect(200);
    fake.onChat((req) => (last(req).role === 'tool' ? { content: 'Within 30 days.' } : { toolCalls: [{ name: 'search_docs', arguments: { query: 'refund' } }] }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'my private question' }).expect(200);

    expect(res.body.status).toBe('succeeded');
    const spans = await prisma.span.findMany({ where: { traceId: res.body.traceId }, select: { id: true, kind: true } });
    expect(spans.map((s) => s.kind).sort()).toEqual(expect.arrayContaining(['agent', 'retrieval']));
    const payloads = await prisma.spanPayload.findMany({ where: { spanId: { in: spans.map((s) => s.id) } } });
    expect(JSON.stringify(payloads)).not.toContain('my private question');
    expect(JSON.stringify(payloads)).not.toContain('refund');
  });
});

describe('agent runs honour payload capture for HTTP tools', () => {
  it('stores no payload for an HTTP tool span when the team turned capture off', async () => {
    const { agent, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
    await agent.put('/api/v1/traces/settings').send({ capturePayloads: false }).expect(200);
    toolBody = '{"secret":"third-party answer"}';
    fake.onChat((req) => (last(req).role === 'tool' ? { content: 'done' } : { toolCalls: [{ name: 'lookup', arguments: { order: 'private-arg' } }] }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'look it up' }).expect(200);

    expect(res.body.status).toBe('succeeded');
    const toolSpan = await prisma.span.findFirstOrThrow({ where: { traceId: res.body.traceId, kind: 'tool', name: 'lookup' } });
    expect(await prisma.spanPayload.count({ where: { spanId: toolSpan.id } })).toBe(0);
  });

  it("follows the run's own capture override over the team setting", async () => {
    const { agent, teamId, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
    toolBody = '{"secret":"third-party answer"}';
    fake.onChat((req) => (last(req).role === 'tool' ? { content: 'done' } : { toolCalls: [{ name: 'lookup', arguments: {} }] }));

    // The team captures (the default); this one call says not to.
    const run = await new AgentRunner().run(teamId, agentId, { message: 'look it up' }, { source: 'api', gateway: { teamId, capturePayloads: false } });

    const toolSpan = await prisma.span.findFirstOrThrow({ where: { traceId: run.traceId!, kind: 'tool', name: 'lookup' } });
    expect(await prisma.spanPayload.count({ where: { spanId: toolSpan.id } })).toBe(0);
  });
});

describe('conversation history replay', () => {
  it('keeps earlier turns when the newest turn alone is over the budget, replaying that turn without its tool rounds', async () => {
    const { agent, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'lookup', executor: { type: 'http', url: toolUrl, method: 'POST' } }));
    // Each result is cut to MAX_TOOL_RESULT_CHARS, so ten of them fill the whole history budget.
    toolBody = 'r'.repeat(MAX_TOOL_RESULT_CHARS + 1000);
    fake.onChat((req) => {
      const turn = String(last(req).content);
      if (last(req).role === 'tool') return { content: 'Found plenty.' };
      if (turn === 'Search everything.') return { toolCalls: Array.from({ length: 10 }, () => ({ name: 'lookup', arguments: {} })) };
      return { content: 'Hello Ada.' };
    });
    const first = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'My name is Ada.', newConversation: true }).expect(200);
    const conversationId = first.body.conversationId as string;
    const big = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Search everything.', conversationId }).expect(200);
    expect(big.body.status).toBe('succeeded');
    fake.reset();
    fake.onChat(() => ({ content: 'You are Ada.' }));

    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'What is my name?', conversationId }).expect(200);

    const history = fake.chatRequests[0]!.messages.slice(1, -1);
    expect(Buffer.byteLength(JSON.stringify(history), 'utf8')).toBeLessThanOrEqual(MAX_CONVERSATION_HISTORY_BYTES);
    expect(history.map((m) => [m.role, m.content])).toEqual([
      ['user', 'My name is Ada.'],
      ['assistant', 'Hello Ada.'],
      ['user', 'Search everything.'],
      ['assistant', 'Found plenty.'],
    ]);
  });

  it("reads only the newest runs a turn can replay, not the conversation's whole past", async () => {
    const { agent, agentId } = await arrange();
    // Each answer is half the budget, so at most the newest two or three runs are of any use.
    fake.onChat(() => ({ content: 'y'.repeat(MAX_CONVERSATION_HISTORY_BYTES / 2) }));
    const first = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'turn 1', newConversation: true }).expect(200);
    const conversationId = first.body.conversationId as string;
    for (const n of [2, 3, 4, 5, 6, 7, 8]) {
      await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: `turn ${n}`, conversationId }).expect(200);
    }

    const loaded = await new AgentRunsRepository().historyFor(conversationId, MAX_CONVERSATION_HISTORY_BYTES);

    // Whatever is read stays within twice the budget, however long the conversation grows.
    expect(Buffer.byteLength(JSON.stringify(loaded), 'utf8')).toBeLessThanOrEqual(2 * MAX_CONVERSATION_HISTORY_BYTES);
    const users = loaded.filter((m) => m.role === 'user').map((m) => m.content);
    expect(users).toContain('turn 8');
    expect(users).not.toContain('turn 1');
    // And the replay built from it is the same as before: the newest whole turns.
    const replay = capConversationHistory(loaded, MAX_CONVERSATION_HISTORY_BYTES);
    expect(replay[replay.length - 2]).toMatchObject({ role: 'user', content: 'turn 8' });
  });

  it('drops the oldest whole turns once a conversation outgrows the history budget', async () => {
    const { agent, agentId } = await arrange();
    const big = 'x'.repeat(Math.ceil(MAX_CONVERSATION_HISTORY_BYTES / 3));
    fake.onChat(() => ({ content: big }));
    const first = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'turn 1', newConversation: true }).expect(200);
    const conversationId = first.body.conversationId as string;
    for (const n of [2, 3, 4]) {
      await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: `turn ${n}`, conversationId }).expect(200);
    }
    fake.reset();
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'turn 5', conversationId }).expect(200);

    const sent = fake.chatRequests[0]!.messages;
    const history = sent.slice(1, -1);
    expect(Buffer.byteLength(JSON.stringify(history), 'utf8')).toBeLessThanOrEqual(MAX_CONVERSATION_HISTORY_BYTES);
    // Cut at a turn boundary: the replay starts with a user turn, and the newest turns survive.
    expect(history[0]!.role).toBe('user');
    expect(history.map((m) => m.content)).toContain('turn 4');
    expect(history.map((m) => m.content)).not.toContain('turn 1');
    expect(last(fake.chatRequests[0]!)).toMatchObject({ role: 'user', content: 'turn 5' });
  });
});
