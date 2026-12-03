import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import {
  authedAgent,
  bindTool,
  FAKE_JINA_KEY,
  createPromptWithVersion,
  createTool,
  registerFakeModels,
  registerFakeReranker,
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../test-utils';
import { processKbIngest } from '../../knowledge/ingest/ingest.processor';
import { AgentRunner } from './agent-runner';

const app = createApp();
let fake: FakeProvider;
let toolServer: http.Server;
let toolUrl: string;
const toolCalls: unknown[] = [];

beforeAll(async () => {
  fake = await startFakeProvider();
  toolServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      toolCalls.push(JSON.parse(raw || '{}'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'shipped', eta: '2 days' }));
    });
  });
  await new Promise<void>((resolve) => toolServer.listen(0, resolve));
  toolUrl = `http://localhost:${(toolServer.address() as AddressInfo).port}/order`;
});
beforeEach(() => {
  fake.reset();
  toolCalls.length = 0;
});
afterAll(async () => {
  toolServer.closeAllConnections();
  await new Promise<void>((resolve) => toolServer.close(() => resolve()));
  await fake.close();
  await prisma.$disconnect();
});

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

/** Calls `tool` with `args` on a user turn, then answers with the tool result's length. */
function scriptToolThenAnswer(tool: string, args: Record<string, unknown>) {
  fake.onChat((req) => {
    if (last(req).role === 'tool') {
      return { content: `Refunds within 30 days. [${String(last(req).content).length}]` };
    }
    return { toolCalls: [{ name: tool, arguments: args }] };
  });
}

/** A team with a knowledge base holding one ingested refund document, and an agent on it. */
async function arrange(opts: { maxSteps?: number } = {}) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ name: 'Product docs', description: 'Refund and shipping policy', embeddingModelId: models.embedModelId })
    .expect(201);
  const up = await authed.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .send({ filename: 'refunds.md', text: 'Refunds are accepted within 30 days of delivery.' })
    .expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `support-${Date.now()}`,
    messages: [{ role: 'system', content: 'You answer support questions using the docs.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Support bot', promptId, modelId: models.chatModelId, maxSteps: opts.maxSteps ?? 8, knowledgeBases: [{ knowledgeBaseId: kb.body.id, topK: 3 }] })
    .expect(201);
  return { ...authed, ...models, kbId: kb.body.id as string, promptId, agentId: created.body.id as string };
}

describe('POST /agents/:agentRef/runs', () => {
  it("gives the model a website page's URL with its passage, so the answer can link the page", async () => {
    const { agent, teamId, kbId } = await arrange();
    const pushed = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .send({ sourceUrl: 'https://shop.example/shipping', filename: 'Shipping', text: 'Shipping is free on orders over 50 EUR.' })
      .expect(201);
    await processKbIngest({ teamId, documentId: pushed.body.data[0].id });
    scriptToolThenAnswer('search_product_docs', { query: 'shipping' });

    await agent.post('/api/v1/agents/Support%20bot/runs').send({ message: 'Is shipping free?', newConversation: true }).expect(200);

    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    const hits = JSON.parse(String(toolMsg.content)) as Array<{ filename: string; url?: string }>;
    expect(hits.find((h) => h.filename === 'Shipping')).toMatchObject({ url: 'https://shop.example/shipping' });
    expect(hits.find((h) => h.filename === 'refunds.md')).not.toHaveProperty('url');
  });

  it('runs the loop on the server, records the run and one trace, and replays it on the next turn', async () => {
    const { agent, agentId } = await arrange();
    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });

    const res = await agent
      .post('/api/v1/agents/Support%20bot/runs')
      .send({ message: 'How long do I have to return something?', newConversation: true })
      .expect(200);

    const run = res.body;
    expect(run).toMatchObject({ agentId, status: 'succeeded', source: 'api', stepCount: 2, error: null });
    expect(run.output).toMatch(/^Refunds within 30 days/);
    expect(run.conversationId).toEqual(expect.any(String));
    expect(run.traceId).toEqual(expect.any(String));
    expect(run.steps.map((s: { kind: string; name?: string }) => `${s.kind}:${s.name ?? ''}`)).toEqual([
      'llm:',
      'tool:search_product_docs',
      'llm:',
    ]);
    expect(run.totalTokens).toBeGreaterThan(0);

    // The model saw the search tool, then the retrieved chunk as the tool result.
    expect(fake.chatRequests[0]!.tools!.map((t) => t.function.name)).toEqual(['search_product_docs']);
    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(JSON.parse(String(toolMsg.content))).toEqual([
      { filename: 'refunds.md', content: 'Refunds are accepted within 30 days of delivery.', score: expect.any(Number) },
    ]);

    // Stored row.
    const row = await prisma.agentRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(row).toMatchObject({ status: 'succeeded', stepCount: 2, traceId: run.traceId, conversationId: run.conversationId });

    // One trace: agent root, two llm children, retrieval under the first llm, embedding under retrieval.
    const trace = await prisma.trace.findUniqueOrThrow({ where: { id: run.traceId } });
    expect(trace).toMatchObject({ sessionId: run.conversationId, name: 'Support bot', status: 'ok' });
    expect(trace.tags).toContain('agent');
    const spans = await prisma.span.findMany({ where: { traceId: run.traceId }, orderBy: { startedAt: 'asc' } });
    const root = spans.find((s) => s.kind === 'agent')!;
    expect(root.parentSpanRef).toBeNull();
    expect(root.status).toBe('ok');
    const llms = spans.filter((s) => s.kind === 'llm');
    expect(llms).toHaveLength(2);
    for (const l of llms) expect(l.parentSpanRef).toBe(root.spanRef);
    const retrieval = spans.find((s) => s.kind === 'retrieval')!;
    expect(retrieval.parentSpanRef).toBe(llms[0]!.spanRef);
    const embedding = spans.find((s) => s.kind === 'embedding')!;
    expect(embedding.parentSpanRef).toBe(retrieval.spanRef);
    const payload = await prisma.spanPayload.findUniqueOrThrow({ where: { spanId: root.id } });
    expect(payload.input).toEqual({ message: 'How long do I have to return something?', variables: {} });
    expect(payload.output).toBe(run.output);

    // Follow-up turn: the model receives the whole first turn, tool round included.
    fake.reset();
    fake.onChat(() => ({ content: 'You are welcome.' }));
    const second = await agent
      .post(`/api/v1/agents/${agentId}/runs`)
      .send({ message: 'Thanks!', conversationId: run.conversationId })
      .expect(200);
    expect(second.body).toMatchObject({ status: 'succeeded', output: 'You are welcome.', conversationId: run.conversationId });
    const seen = fake.chatRequests[0]!.messages.map((m) => m.role);
    expect(seen).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
    expect(fake.chatRequests[0]!.messages[1]!.content).toBe('How long do I have to return something?');
    expect(fake.chatRequests[0]!.messages[5]!.content).toBe('Thanks!');

    // Conversation views.
    const convs = await agent.get(`/api/v1/agents/${agentId}/conversations`).expect(200);
    expect(convs.body.data).toEqual([expect.objectContaining({ id: run.conversationId, title: 'How long do I have to return something?' })]);
    const conv = await agent.get(`/api/v1/agents/${agentId}/conversations/${run.conversationId}`).expect(200);
    expect(conv.body.runs.map((r: { id: string }) => r.id)).toEqual([run.id, second.body.id]);
    const runs = await agent.get(`/api/v1/agents/${agentId}/runs`).expect(200);
    expect(runs.body).toMatchObject({ total: 2, page: 1 });
    await agent.get(`/api/v1/agents/${agentId}/runs/${run.id}`).expect(200);

    await agent.delete(`/api/v1/agents/${agentId}/conversations/${run.conversationId}`).expect(204);
    expect((await agent.get(`/api/v1/agents/${agentId}/conversations`).expect(200)).body.data).toEqual([]);
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'x', conversationId: run.conversationId }).expect(404);
  });

  it('stops at maxSteps when the model keeps calling tools', async () => {
    const { agent, agentId } = await arrange({ maxSteps: 2 });
    fake.onChat(() => ({ content: 'Still looking', toolCalls: [{ name: 'search_product_docs', arguments: { query: 'refund' } }] }));

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Refunds?' }).expect(200);
    expect(res.body).toMatchObject({ status: 'max_steps', stepCount: 2, output: 'Still looking', conversationId: null });
    expect(fake.chatRequests).toHaveLength(2);
  });

  it('runs an http tool under the model call that asked for it, and feeds tool errors back', async () => {
    const { agent, promptId, agentId } = await arrange();
    const toolId = await createTool(agent, {
      name: 'get_order',
      executor: { type: 'http', url: toolUrl, method: 'POST' },
      parametersSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    });
    await bindTool(agent, promptId, toolId);
    fake.onChat((req) => {
      if (last(req).role === 'tool') return { content: `Answer: ${String(last(req).content)}` };
      return {
        toolCalls: [
          { name: 'get_order', arguments: { id: 'A1' } },
          { name: 'no_such_tool', arguments: {} },
        ],
      };
    });

    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Where is order A1?' }).expect(200);
    expect(res.body.status).toBe('succeeded');
    expect(toolCalls).toEqual([{ id: 'A1' }]);
    const toolMsgs = fake.chatRequests[1]!.messages.filter((m) => m.role === 'tool');
    expect(JSON.parse(String(toolMsgs[0]!.content))).toEqual({ status: 'shipped', eta: '2 days' });
    expect(JSON.parse(String(toolMsgs[1]!.content))).toEqual({ error: expect.stringMatching(/no_such_tool/) });
    expect(res.body.steps.filter((s: { kind: string }) => s.kind === 'tool').map((s: { ok: boolean }) => s.ok)).toEqual([true, false]);

    const spans = await prisma.span.findMany({ where: { traceId: res.body.traceId } });
    const firstLlm = spans.filter((s) => s.kind === 'llm').sort((a, b) => +a.startedAt - +b.startedAt)[0]!;
    const toolSpan = spans.find((s) => s.kind === 'tool' && s.name === 'get_order')!;
    expect(toolSpan.parentSpanRef).toBe(firstLlm.spanRef);
  });

  it('refuses before any run exists: client tool, unknown agent, other team’s conversation', async () => {
    const { agent, promptId, agentId } = await arrange();
    await bindTool(agent, promptId, await createTool(agent, { name: 'open_modal', executor: { type: 'client' } }));
    const res = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi' }).expect(422);
    expect(res.body.error.code).toBe('AGENT_CLIENT_TOOL_UNSUPPORTED');
    expect(res.body.error.message).toMatch(/open_modal/);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);

    await agent.post('/api/v1/agents/nobody/runs').send({ message: 'hi' }).expect(404);

    const other = await arrange();
    fake.onChat(() => ({ content: 'hello' }));
    const theirs = await other.agent.post(`/api/v1/agents/${other.agentId}/runs`).send({ message: 'hi', newConversation: true }).expect(200);
    await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi', conversationId: theirs.body.conversationId }).expect(404);
  });

  it('records a failed run when the provider fails, and finds nothing in a base still ingesting', async () => {
    const { agent, agentId, kbId } = await arrange();
    fake.onChat(() => ({ status: 500, body: { error: { message: 'upstream down' } } }));
    const failed = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'hi' }).expect(200);
    expect(failed.body.status).toBe('failed');
    expect(failed.body.error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
    expect((await prisma.trace.findUniqueOrThrow({ where: { id: failed.body.traceId } })).status).toBe('error');

    await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'new.md', text: 'Pending text' }).expect(201);
    // A first upload that is still pending has no chunks yet (an edited document keeps its old ones).
    await prisma.knowledgeDocument.updateMany({ where: { knowledgeBaseId: kbId }, data: { status: 'pending', indexedHash: null } });
    await prisma.knowledgeChunk.deleteMany({ where: { knowledgeBaseId: kbId } });
    fake.reset();
    scriptToolThenAnswer('search_product_docs', { query: 'refund' });
    const empty = await agent.post(`/api/v1/agents/${agentId}/runs`).send({ message: 'Refunds?' }).expect(200);
    expect(empty.body.status).toBe('succeeded');
    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(JSON.parse(String(toolMsg.content))).toEqual([]);
  });

  it('fails a run that passes its deadline with AGENT_RUN_TIMEOUT', async () => {
    const { teamId, agentId } = await arrange();
    fake.onChat(async () => {
      await new Promise((r) => setTimeout(r, 400));
      return { content: 'late' };
    });
    const run = await new AgentRunner().run(teamId, agentId, { message: 'hi' }, { source: 'api', gateway: { teamId }, deadlineMs: 100 });
    expect(run.status).toBe('failed');
    expect(run.error).toMatchObject({ code: 'AGENT_RUN_TIMEOUT' });
  });

  it('applies a virtual key: a key not allowed the chat model gets 403 and no run', async () => {
    const { agent, agentId } = await arrange();
    const key = await agent.post('/api/v1/gateway/keys').send({ name: 'narrow', allowedModels: ['other-model'] }).expect(201);
    fake.onChat(() => ({ content: 'hi' }));
    const res = await request(app)
      .post(`/api/v1/agents/${agentId}/runs`)
      .set('Authorization', `Bearer ${key.body.key}`)
      .send({ message: 'hi' })
      .expect(403);
    expect(res.body.error.code).toBe('MODEL_NOT_ALLOWED');
    expect(fake.chatRequests).toHaveLength(0);
    expect(await prisma.agentRun.count({ where: { agentId } })).toBe(0);
  });
});

describe('knowledge search settings in an agent run', () => {
  /** Adds an agent on the arranged base with its own search settings, then forgets the save's probes. */
  async function agentWith(a: Awaited<ReturnType<typeof arrange>>, name: string, settings: Record<string, unknown>): Promise<string> {
    const res = await a.agent
      .post('/api/v1/agents')
      .send({ name, promptId: a.promptId, modelId: a.chatModelId, knowledgeBases: [{ knowledgeBaseId: a.kbId, topK: 3, ...settings }] })
      .expect(201);
    fake.rerankRequests.length = 0;
    return res.body.id as string;
  }
  /** The arranged team plus a rerank model on its own Jina connection. */
  async function arrangeWithReranker() {
    const a = await arrange();
    return { ...a, ...(await registerFakeReranker(a.agent, fake)) };
  }
  const toolResult = () => JSON.parse(String(fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!.content));

  it('two agents search one base with different settings', async () => {
    const a = await arrangeWithReranker();
    const reranked = await agentWith(a, 'Reranked', { rerankModelId: a.rerankModelId });
    const plain = await agentWith(a, 'Plain', {});

    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    await a.agent.post(`/api/v1/agents/${plain}/runs`).send({ message: 'Refunds?' }).expect(200);
    expect(fake.rerankRequests).toHaveLength(0);
    expect(toolResult()[0].rerankScore).toBeUndefined();

    fake.reset();
    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    const run = await a.agent.post(`/api/v1/agents/${reranked}/runs`).send({ message: 'Refunds?' }).expect(200);
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]).toMatchObject({ model: 'jina-reranker-v3', top_n: 3 });
    expect(fake.rerankRequests[0]!.auth).toBe(`Bearer ${FAKE_JINA_KEY}`);
    expect(toolResult()[0]).toMatchObject({ filename: 'refunds.md', rerankScore: expect.any(Number) });

    // The rerank call is a span under the retrieval span, carrying the model and its usage row.
    const spans = await prisma.span.findMany({ where: { traceId: run.body.traceId } });
    const retrieval = spans.find((s) => s.kind === 'retrieval')!;
    const rerank = spans.find((s) => s.name === 'rerank')!;
    expect(rerank.parentSpanRef).toBe(retrieval.spanRef);
    expect(rerank).toMatchObject({ model: a.rerankModel, provider: 'jina' });
    expect(rerank.attributes).toMatchObject({ modelId: a.rerankModelId, candidates: 1, kept: 1 });
    const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: rerank.gatewayRequestId! } });
    expect(row).toMatchObject({ teamId: a.teamId, provider: 'jina', gatewayModelId: a.rerankModelId, meta: { kind: 'rerank', documents: 1 } });
  });

  it("the decider sees the user's message", async () => {
    const a = await arrange();
    const id = await agentWith(a, 'Decided', { deciderModelId: a.decideModelId });
    expect(fake.decisionRequests).toHaveLength(1); // the probe made when the agent was saved
    fake.decisionRequests.length = 0;

    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    await a.agent.post(`/api/v1/agents/${id}/runs`).send({ message: 'Are refunds accepted within 30 days?' }).expect(200);

    expect(fake.decisionRequests).toHaveLength(1);
    const state = fake.decisionRequests[0]!.state;
    expect(state).toContain('Search query: refund window\n');
    expect(state).toContain("User's message: Are refunds accepted within 30 days?\n");
    expect(state).toContain('[1] Refunds are accepted within 30 days of delivery.');
    expect(Object.values(fake.decisionRequests[0]!.questions)[0]).toMatchObject({
      instructions: "Does passage [1] contain information needed to answer the user's message or the search query?",
    });
    expect(toolResult()[0]).toMatchObject({ filename: 'refunds.md', decision: 0.9 });
  });

  it('an agent gets the not-found text when the decider drops everything', async () => {
    const a = await arrange();
    const id = await agentWith(a, 'Decided', { deciderModelId: a.decideModelId });
    fake.onDecide((_state, questions) => Object.fromEntries(Object.keys(questions).map((q) => [q, 0.05])));

    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    const run = await a.agent.post(`/api/v1/agents/${id}/runs`).send({ message: 'Refunds?' }).expect(200);

    expect(toolResult()).toEqual({
      result: 'No relevant passage was found for this query. Try different words, or tell the user you could not find it.',
    });
    const retrieval = (await prisma.span.findMany({ where: { traceId: run.body.traceId } })).find((s) => s.kind === 'retrieval')!;
    expect(retrieval.attributes).toMatchObject({ hits: 0, dropped: 1 });
  });

  it('rerank and decision each show as their own span, with what went in and what came out', async () => {
    const a = await arrangeWithReranker();
    const id = await agentWith(a, 'Both stages', { rerankModelId: a.rerankModelId, deciderModelId: a.decideModelId });
    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    const run = await a.agent.post(`/api/v1/agents/${id}/runs`).send({ message: 'Refunds?' }).expect(200);

    const spans = await prisma.span.findMany({ where: { traceId: run.body.traceId }, include: { payload: true } });
    const retrieval = spans.find((s) => s.kind === 'retrieval')!;
    const rerank = spans.find((s) => s.kind === 'rerank')!;
    const decision = spans.find((s) => s.kind === 'decision')!;
    expect(rerank).toMatchObject({ name: 'rerank', parentSpanRef: retrieval.spanRef, model: a.rerankModel, provider: 'jina' });
    // One decision span: it carries the judge call's model, tokens, cost and usage row itself.
    expect(spans.filter((s) => s.name.startsWith('decide '))).toHaveLength(0);
    expect(decision).toMatchObject({ name: 'decision', parentSpanRef: retrieval.spanRef, model: a.decideModel, promptTokens: 336 });
    const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: decision.gatewayRequestId! } });
    expect(row).toMatchObject({ gatewayModelId: a.decideModelId, meta: { kind: 'decision', questions: 1 } });

    // Payloads are captured (the team default): the query and candidates in, the ranking or verdicts out.
    expect(rerank.payload!.input).toMatchObject({ query: 'refund window', candidates: [{ filename: 'refunds.md' }] });
    expect(rerank.payload!.output).toEqual([{ rank: 1, position: 1, filename: 'refunds.md', rerankScore: expect.any(Number) }]);
    expect(decision.payload!.input).toMatchObject({ query: 'refund window', userMessage: 'Refunds?', threshold: 0.5 });
    expect(decision.payload!.output).toEqual([{ position: 1, filename: 'refunds.md', decision: 0.9, kept: true }]);
  });

  it('a rerank stage that fails mid-run is skipped, not fatal', async () => {
    const a = await arrangeWithReranker();
    const id = await agentWith(a, 'Reranked', { rerankModelId: a.rerankModelId });
    fake.onRerank(null);
    scriptToolThenAnswer('search_product_docs', { query: 'refund window' });
    const run = await a.agent.post(`/api/v1/agents/${id}/runs`).send({ message: 'Refunds?' }).expect(200);
    expect(run.body.status).toBe('succeeded');
    expect(toolResult()[0]).toMatchObject({ filename: 'refunds.md' });
    expect(toolResult()[0].rerankScore).toBeUndefined();
    const spans = await prisma.span.findMany({ where: { traceId: run.body.traceId } });
    expect(spans.find((s) => s.kind === 'retrieval')!.attributes).toMatchObject({ stages: { rerank: { ok: false } } });
    // The skipped stage is on its span, linked to the error row the failed call wrote.
    const rerank = spans.find((s) => s.name === 'rerank')!;
    expect(rerank.status).toBe('error');
    expect(rerank.errorMessage).toContain('rerank backend down');
    const row = await prisma.gatewayRequest.findUniqueOrThrow({ where: { id: rerank.gatewayRequestId! } });
    expect(row).toMatchObject({ status: 'error', errorCode: 'RERANK_FAILED', gatewayModelId: a.rerankModelId });
  });
});
