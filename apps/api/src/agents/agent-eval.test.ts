import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, createPromptWithVersion, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { processKbIngest } from '../knowledge/ingest/ingest.processor';
import { processCell } from '../evaluations/runs/cell.processor';
import { getJudgeQueue } from '../evaluations/queue';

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
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
  const up = await authed.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .send({ filename: 'refunds.md', text: 'Refunds within 30 days.' })
    .expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  const promptId = await createPromptWithVersion(authed.agent, {
    name: `eval-${Date.now()}`,
    messages: [{ role: 'system', content: 'Answer in a {{ tone }} tone.' }],
  });
  const created = await authed.agent
    .post('/api/v1/agents')
    .send({ name: 'Eval bot', promptId, modelId: models.chatModelId, knowledgeBases: [{ knowledgeBaseId: kb.body.id }] })
    .expect(201);
  const dataset = (await authed.agent.post('/api/v1/datasets').send({ name: 'agent questions' }).expect(201)).body;
  await authed.agent
    .post(`/api/v1/datasets/${dataset.id}/examples`)
    .send({ input: { message: 'How long for refunds?', tone: 'friendly' }, criteria: 'Says 30 days.' })
    .expect(201);
  await authed.agent
    .post(`/api/v1/datasets/${dataset.id}/examples`)
    .send({
      input: { message: 'And for exchanges?', tone: 'formal' },
      history: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello! How can I help?' },
      ],
    })
    .expect(201);
  return { ...authed, ...models, agentId: created.body.id as string, datasetId: dataset.id as string };
}

describe('an agent as an experiment target', () => {
  it('runs the agent once per example and records the answer, its trace and the agent id', async () => {
    const { agent, teamId, agentId, datasetId, chatModel } = await arrange();
    fake.onChat((req) =>
      req.messages[req.messages.length - 1]!.role === 'tool' ? { content: '30 days.' } : { toolCalls: [{ name: 'search_docs', arguments: { query: 'refund' } }] },
    );

    const exp = await agent
      .post('/api/v1/experiments')
      .send({ dataset_id: datasetId, agent_id: agentId, judge_model: chatModel, name: 'agent eval' })
      .expect(201);
    expect(exp.body.config).toMatchObject({ kind: 'agent', agentId });

    const started = await agent.post(`/api/v1/experiments/${exp.body.id}/runs`).expect(202);
    const run = await prisma.experimentRun.findUniqueOrThrow({ where: { id: started.body.run_id } });
    const grid = run.grid as unknown as Array<{ cellKey: string; variantKind: string; variantLabel: string; model: string; agentId?: string }>;
    expect(grid).toEqual([expect.objectContaining({ variantKind: 'agent', variantLabel: 'Eval bot', model: chatModel, agentId })]);

    const examples = run.exampleSnapshot as unknown as Array<{ exampleId: string }>;
    for (const ex of examples) {
      await processCell({
        teamId,
        runId: run.id,
        cellKey: grid[0]!.cellKey,
        variantKind: 'agent',
        agentId,
        variantLabel: grid[0]!.variantLabel,
        model: grid[0]!.model,
        exampleId: ex.exampleId,
        judgeModel: chatModel,
      });
    }

    const results = await prisma.evalResult.findMany({ where: { experimentRunId: run.id } });
    expect(results).toHaveLength(2);
    for (const r of results) {
      expect(r).toMatchObject({ variantKind: 'agent', agentId, output: '30 days.', errorMessage: null });
      const trace = await prisma.trace.findUniqueOrThrow({ where: { id: r.traceId! } });
      expect(trace.tags).toContain('agent');
    }
    const runs = await prisma.agentRun.findMany({ where: { agentId } });
    expect(runs.map((r) => r.source)).toEqual(['eval', 'eval']);

    // The prompt variable came from the example, and the example's history was replayed.
    const withHistory = fake.chatRequests.find((r) => r.messages.some((m) => m.content === 'Hello! How can I help?'))!;
    expect(withHistory.messages[0]).toMatchObject({ role: 'system', content: 'Answer in a formal tone.' });
    expect(withHistory.messages.map((m) => m.role).slice(0, 4)).toEqual(['system', 'user', 'assistant', 'user']);
    // A finished agent run can be re-judged: no template is re-rendered for an agent cell.
    await prisma.experimentRun.update({ where: { id: run.id }, data: { status: 'succeeded', endedAt: new Date() } });
    // The judge jobs this test queued are never consumed (no worker runs here); clear them.
    await getJudgeQueue().obliterate({ force: true });
    const rejudge = await agent.post(`/api/v1/runs/${run.id}/rejudge`).send({}).expect(202);
    expect(rejudge.body).toMatchObject({ rejudging: 2 });
  });

  it('refuses an experiment for an unknown agent and a cell whose example has no message', async () => {
    const { agent, teamId, agentId, datasetId, chatModel } = await arrange();
    await agent
      .post('/api/v1/experiments')
      .send({ dataset_id: datasetId, agent_id: '00000000-0000-4000-8000-000000000000', judge_model: chatModel })
      .expect(404);

    const ds = (await agent.post('/api/v1/datasets').send({ name: 'no message' }).expect(201)).body;
    await agent.post(`/api/v1/datasets/${ds.id}/examples`).send({ input: { tone: 'calm' } }).expect(201);
    const exp = await agent.post('/api/v1/experiments').send({ dataset_id: ds.id, agent_id: agentId, judge_model: chatModel }).expect(201);
    const started = await agent.post(`/api/v1/experiments/${exp.body.id}/runs`).expect(202);
    const run = await prisma.experimentRun.findUniqueOrThrow({ where: { id: started.body.run_id } });
    const grid = run.grid as unknown as Array<{ cellKey: string; variantLabel: string; model: string }>;
    const ex = (run.exampleSnapshot as unknown as Array<{ exampleId: string }>)[0]!;
    await expect(
      processCell({ teamId, runId: run.id, cellKey: grid[0]!.cellKey, variantKind: 'agent', agentId, variantLabel: grid[0]!.variantLabel, model: grid[0]!.model, exampleId: ex.exampleId, judgeModel: chatModel }),
    ).rejects.toThrow(/input\.message/);
  });
});
