import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { UnrecoverableError } from 'bullmq';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { processOptimize, processCell } from '../runs';
import { getCellsQueue, getFlowProducer, getOptimizeQueue, getRedisConnection } from '../queue';
import { authedAgent, signupTestUser } from '../../test-utils';

/** One `exampleSnapshot` entry as frozen onto `ExperimentRun` (see `runs.types.ts`'s `RunSnapshotExample`). */
interface FrozenExample {
  exampleId: string;
  input: Record<string, unknown>;
  criteria: string | null;
}

/** One `grid` cell as frozen onto `ExperimentRun` by `processOptimize`. */
interface FrozenGridCell {
  cellKey: string;
  variantKind: string;
  variantLabel: string;
  model: string;
  promptCandidateId?: string;
  promptVersionId?: string;
}

const app = createApp();

/** Builds an OpenAI-shaped chat.completion whose assistant content is the optimizer's JSON candidate list. */
function cannedOptimizer(candidates: Array<{ messages: Array<{ role: string; content: string }>; rationale: string }>): unknown {
  return {
    id: 'chatcmpl-optimize',
    object: 'chat.completion',
    created: 1751536800,
    model: 'gpt-4o-mini',
    choices: [
      { index: 0, message: { role: 'assistant', content: JSON.stringify({ candidates }) }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 50, completion_tokens: 40, total_tokens: 90 },
  };
}

/** Canned OpenAI-shaped chat.completion for a plain (non-optimizer) cell call. */
const CANNED_CELL_OPENAI = {
  id: 'chatcmpl-cell',
  object: 'chat.completion',
  created: 1751536800,
  model: 'gpt-4o-mini',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Al replied in third person.' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
};

function mockFetchOnce(body: unknown, ok = true, status = 200): jest.SpyInstance {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response);
}

async function createConnection(agent: ReturnType<typeof request.agent>): Promise<string> {
  const res = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai', label: 'openai test', apiKey: 'sk-test-abcdAB12', config: {} })
    .expect(201);
  return res.body.id;
}

async function registerModel(agent: ReturnType<typeof request.agent>, credentialId: string, name = 'gpt-4o-mini'): Promise<void> {
  await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'chat', publicName: name, upstreamModel: name, credentialId })
    .expect(201);
}

/**
 * Arranges everything an optimize test needs: a registered `gpt-4o-mini`
 * model, a prompt with a committed v1 ("Answer as {{ name }}") promoted to
 * production, and a dataset with two criteria-bearing examples (the
 * "failing cases" the optimizer is asked to fix).
 */
async function arrangeOptimizeBasics(
  agent: ReturnType<typeof request.agent>,
): Promise<{ promptId: string; datasetId: string }> {
  const credId = await createConnection(agent);
  await registerModel(agent, credId);

  const prompt = (await agent.post('/api/v1/prompts').send({ name: 'greeting' }).expect(201)).body;
  await agent
    .post(`/api/v1/prompts/${prompt.id}/versions`)
    .send({ messages: [{ role: 'system', content: 'Answer as {{ name }}' }] })
    .expect(201);
  await agent.post(`/api/v1/prompts/${prompt.id}/aliases/production/promote`).send({ version_number: 1 }).expect(200);

  const dataset = (await agent.post('/api/v1/datasets').send({ name: 'cases' }).expect(201)).body;
  await agent
    .post(`/api/v1/datasets/${dataset.id}/examples`)
    .send({ input: { name: 'Al' }, criteria: 'reply in third person' })
    .expect(201);
  await agent
    .post(`/api/v1/datasets/${dataset.id}/examples`)
    .send({ input: { name: 'Bo' }, criteria: 'no first person' })
    .expect(201);

  return { promptId: prompt.id, datasetId: dataset.id };
}

async function truncateTables(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE
    prompt_candidates, eval_results, experiment_runs, experiments,
    dataset_examples, datasets,
    span_payloads, spans, trace_feedback, traces, team_trace_settings,
    gateway_requests, gateway_cache, budgets, virtual_keys,
    gateway_model_fallbacks, gateway_models, provider_connections,
    prompt_aliases, prompt_versions, prompts,
    audit_log, api_keys, team_members, teams, users
  RESTART IDENTITY CASCADE`);
}

beforeEach(async () => {
  await truncateTables();
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await truncateTables();
  await prisma.$disconnect();

  // Same reasoning as run-engine.test.ts's afterAll: this file also opens a
  // real ioredis connection via the memoized getFlowProducer()/
  // getRedisConnection() singletons (processOptimize enqueues a Flow), and a
  // separate Jest test file gets its own fresh module registry, so this
  // teardown is not shared with run-engine.test.ts's — it must close its own
  // connection or Jest hangs after this file's tests finish.
  await getFlowProducer().close();
  await getRedisConnection().quit();
});

describe('an optimize job queued before judges were chosen per request', () => {
  it('fails at once, before the paid optimizer call or any cell, and is not retried', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    mockFetchOnce(cannedOptimizer([{ messages: [{ role: 'system', content: 'Hi {{ name }}' }], rationale: 'x' }]));
    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1 })
        .expect(202)
    ).body;
    const experimentId = (await prisma.experimentRun.findUniqueOrThrow({ where: { id: run.run_id } })).experimentId;
    jest.restoreAllMocks();
    const fetchSpy = jest.spyOn(global, 'fetch');

    // A legacy payload: no `judgeModel`, so every judge job it would enqueue must fail.
    const legacyJob = { teamId, userId, promptId, experimentId, runId: run.run_id, datasetId, models: ['gpt-4o-mini'], draftCount: 1 };
    const err = await processOptimize(legacyJob).catch((e: Error) => e);

    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toMatch(/judge model/i);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await prisma.promptCandidate.count({ where: { experimentRunId: run.run_id } })).toBe(0);
  });
});

describe('POST /prompts/:promptId/optimize + processOptimize', () => {
  // The optimizer's own call is retried in-function (EVAL_OPTIMIZE_CALL_ATTEMPTS, 3).
  // A refused key fails the same way each time, so it must be sent once, not three times.
  it('sends the optimizer call once when the gateway answers a permanent 409', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1 })
        .expect(202)
    ).body;
    const experimentId = (await prisma.experimentRun.findUniqueOrThrow({ where: { id: run.run_id } })).experimentId;
    jest.restoreAllMocks();
    mockFetchOnce({ error: { message: 'Incorrect API key provided' } }, false, 401);

    const err = await processOptimize({
      teamId, userId, promptId, experimentId, runId: run.run_id, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 1,
    }).catch((e: Error) => e);

    expect((err as { code?: string }).code).toBe('PROVIDER_AUTH_FAILED');
    expect(await prisma.gatewayRequest.count({ where: { teamId } })).toBe(1);
  });

  it('drafts candidates and runs them + production baseline through the grid', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'third person' },
        { messages: [{ role: 'system', content: 'Reply re {{ name }}, no first person' }], rationale: 'no I' },
      ]),
    );

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
        .expect(202)
    ).body;
    expect(run.status).toBe('queued');

    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const experimentId = runRowBefore!.experimentId;
    // The judge is recorded on the run at start, like an experiment run. No
    // judge_prompt_id was sent, so the built-in judge grades: no version id.
    expect(runRowBefore!.judgeModel).toBe('gpt-4o-mini');
    expect(runRowBefore!.judgePromptVersionId).toBeNull();

    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 2,
    });

    const report = (await agent.get(`/api/v1/runs/${run.run_id}/report`).expect(200)).body;
    expect(report.judge).toEqual({ model: 'gpt-4o-mini', promptVersionId: null });

    const candidates = await prisma.promptCandidate.findMany({ where: { experimentRunId: run.run_id } });
    expect(candidates.length).toBe(2);
    expect(candidates.map((c) => c.label).sort()).toEqual(['candidate-A', 'candidate-B']);

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const grid = runRow!.grid as Array<{ variantKind: string; variantLabel: string; model: string }>;
    expect(grid.some((c) => c.variantKind === 'candidate')).toBe(true);
    // No `alias` was requested, so the baseline resolves to the prompt's
    // `production` alias (which arrangeOptimizeBasics points at v1) — the
    // production-alias-first default (design "Alias-based baseline", FAQ Q21).
    expect(grid.some((c) => c.variantLabel === 'production')).toBe(true);
    // 2 candidates + 1 baseline, x 1 model = 3 grid cells.
    expect(grid.length).toBe(3);

    // The run-history list reads `kind` off exactly this grid, so an optimize
    // run must show up as one rather than as a plain evaluation.
    const historyRow = (await agent.get('/api/v1/runs').expect(200)).body.data[0];
    expect(historyRow.id).toBe(run.run_id);
    expect(historyRow.kind).toBe('optimize');
    expect(historyRow.variantCount).toBe(3);
    expect(historyRow.modelCount).toBe(1);
  });

  it("threads a dataset example's frozen history into the optimizer's own gateway call", async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const credId = await createConnection(agent);
    await registerModel(agent, credId);

    const prompt = (await agent.post('/api/v1/prompts').send({ name: 'support' }).expect(201)).body;
    await agent
      .post(`/api/v1/prompts/${prompt.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'Reply to {{ name }}' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${prompt.id}/aliases/production/promote`).send({ version_number: 1 }).expect(200);

    const dataset = (await agent.post('/api/v1/datasets').send({ name: 'cases-with-history' }).expect(201)).body;
    await agent
      .post(`/api/v1/datasets/${dataset.id}/examples`)
      .send({
        input: { name: 'Al' },
        criteria: 'too curt',
        history: [{ role: 'user', content: 'My order is late' }, { role: 'assistant', content: 'What is your order number?' }],
      })
      .expect(201);

    mockFetchOnce(cannedOptimizer([{ messages: [{ role: 'user', content: 'Reply warmly to {{ name }}' }], rationale: 'warmer tone' }]));

    const run = (
      await agent
        .post(`/api/v1/prompts/${prompt.id}/optimize`)
        .send({ dataset_id: dataset.id, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1 })
        .expect(202)
    ).body;
    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });

    await processOptimize({
      teamId,
      userId,
      promptId: prompt.id,
      experimentId: runRowBefore!.experimentId,
      runId: run.run_id,
      datasetId: dataset.id,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 1,
    });

    const fetchMock = global.fetch as unknown as jest.Mock;
    const sentBody = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    const userMessage = sentBody.messages.find((m: { role: string }) => m.role === 'user');
    expect(userMessage.content).toContain('Conversation history leading up to this case');
    expect(userMessage.content).toContain('My order is late');
  });

  it('optimizer returns one valid + one template-broken candidate -> exactly 1 candidate stored', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'third person' },
        { messages: [{ role: 'system', content: 'broken {{ unclosed' }], rationale: 'broken' },
      ]),
    );

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
        .expect(202)
    ).body;

    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const experimentId = runRowBefore!.experimentId;

    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 2,
    });

    const candidates = await prisma.promptCandidate.findMany({ where: { experimentRunId: run.run_id } });
    expect(candidates.length).toBe(1);
    expect(candidates[0]!.rationale).toBe('third person');
  });

  it('optimizer returns only invalid candidates -> run is marked failed', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'broken {{ unclosed' }], rationale: 'broken1' },
        { messages: [{ role: 'system', content: 'also broken {{ unclosed too' }], rationale: 'broken2' },
      ]),
    );

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
        .expect(202)
    ).body;

    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const experimentId = runRowBefore!.experimentId;

    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 2,
    });

    const candidates = await prisma.promptCandidate.findMany({ where: { experimentRunId: run.run_id } });
    expect(candidates.length).toBe(0);

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    expect(runRow!.status).toBe('failed');
    // The error names *why* each candidate was dropped, not just that none
    // survived: "no valid candidates" alone hid a real case where the optimizer
    // returned good rewrites that were all rejected on a variable-set mismatch.
    expect(runRow!.error).toContain('optimizer produced no valid candidates');
    expect(runRow!.error).toContain('candidate 1: template does not parse');
    expect(runRow!.endedAt).not.toBeNull();
  });

  it('rejects an optimizer_model the team has not registered, naming where to add it', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const res = await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', optimizer_model: 'not-registered-anywhere' })
      .expect(400);

    expect(res.body.error.message).toContain("not-registered-anywhere");
    expect(res.body.error.message).toContain('Gateway');
    // Nothing was started: an unusable optimizer model must fail before a run exists.
    expect(await prisma.experimentRun.count()).toBe(0);
  });

  it('defaults the optimizer model to the first swept model, which is registered by construction', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini' })
        .expect(202)
    ).body;

    expect(run.optimizer_model).toBe('gpt-4o-mini');
  });

  it('uses the requested optimizer_model for the drafting call, not the swept model', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    // A second registered model, so the optimizer and the sweep can differ.
    const credId = (
      await agent
        .post('/api/v1/gateway/connections')
        .send({ provider: 'openai', label: 'openai 2', apiKey: 'sk-test-abcdAB12', config: {} })
        .expect(201)
    ).body.id;
    await agent
      .post('/api/v1/gateway/models')
      .send({ kind: 'chat', publicName: 'gpt-4o', upstreamModel: 'gpt-4o', credentialId: credId })
      .expect(201);

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', optimizer_model: 'gpt-4o', draft_count: 1 })
        .expect(202)
    ).body;
    expect(run.optimizer_model).toBe('gpt-4o');

    const spy = mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'Answer about {{ name }} plainly' }], rationale: 'plain' },
      ]),
    );

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: runRow!.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      optimizerModel: 'gpt-4o',
      judgeModel: 'gpt-4o-mini',
      draftCount: 1,
    });

    // The drafting call is the one that must carry the optimizer model.
    const body = JSON.parse((spy.mock.calls[0][1] as { body: string }).body);
    expect(body.model).toBe('gpt-4o');
  });

  it('a team optimizer prompt replaces the built-in instructions but never the data message or the JSON contract', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const optimizerPrompt = (
      await agent.post('/api/v1/prompts').send({ name: 'house-optimizer' }).expect(201)
    ).body;
    await agent
      .post(`/api/v1/prompts/${optimizerPrompt.id}/versions`)
      .send({
        messages: [
          { role: 'system', content: 'Rewrite in our house style. Never exceed {{ draftCount }} options.' },
        ],
      })
      .expect(201);
    await agent
      .post(`/api/v1/prompts/${optimizerPrompt.id}/aliases/production/promote`)
      .send({ version_number: 1 })
      .expect(200);

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({
          dataset_id: datasetId,
          models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini',
          optimizer_prompt_id: optimizerPrompt.id,
          draft_count: 2,
        })
        .expect(202)
    ).body;

    const spy = mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'House style about {{ name }}' }], rationale: 'house' },
      ]),
    );

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: runRow!.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      optimizerModel: 'gpt-4o-mini',
      optimizerPromptId: optimizerPrompt.id,
      judgeModel: 'gpt-4o-mini',
      draftCount: 2,
    });

    const sent = JSON.parse((spy.mock.calls[0][1] as { body: string }).body).messages;
    const joined = sent.map((m: { content: string }) => m.content).join('\n');

    // The team's instructions are in, rendered.
    expect(joined).toContain('Rewrite in our house style');
    expect(joined).toContain('Never exceed 2 options');
    // The built-in instructions are out.
    expect(joined).not.toContain('You are an expert prompt engineer');
    // The untrusted-data isolation and the parser's contract are NOT optional.
    expect(joined).toContain('<<<PRODUCTION_TEMPLATE_START>>>');
    expect(joined).toContain('COMPLETE message array');
    expect(sent[sent.length - 1].role).toBe('system');
    expect(sent[sent.length - 1].content).toContain('Return EXACTLY 2 candidates.');
  });

  it('a team optimizer prompt still tells the optimizer to satisfy a custom judge prompt, and not to copy its placeholders', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const optimizerPrompt = (await agent.post('/api/v1/prompts').send({ name: 'house-optimizer' }).expect(201)).body;
    await agent
      .post(`/api/v1/prompts/${optimizerPrompt.id}/versions`)
      .send({ messages: [{ role: 'system', content: 'Rewrite in our house style.' }] })
      .expect(201);
    const judgePrompt = (await agent.post('/api/v1/prompts').send({ name: 'house-judge' }).expect(201)).body;
    const judgeV1 = (
      await agent
        .post(`/api/v1/prompts/${judgePrompt.id}/versions`)
        .send({ messages: [{ role: 'user', content: 'Score 0 unless the reply is JSON. {{ criteria }} {{ output }}' }] })
        .expect(201)
    ).body;

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({
          dataset_id: datasetId,
          models: ['gpt-4o-mini'],
          judge_model: 'gpt-4o-mini',
          optimizer_prompt_id: optimizerPrompt.id,
          judge_prompt_id: judgePrompt.id,
          draft_count: 1,
        })
        .expect(202)
    ).body;

    const spy = mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'House style about {{ name }}' }], rationale: 'house' }]),
    );
    const runRow = await prisma.experimentRun.findUniqueOrThrow({ where: { id: run.run_id } });
    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: runRow.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      optimizerModel: 'gpt-4o-mini',
      optimizerPromptId: optimizerPrompt.id,
      judgeModel: 'gpt-4o-mini',
      judgePromptVersionId: judgeV1.id,
      draftCount: 1,
    });

    const sent = JSON.parse((spy.mock.calls[0][1] as { body: string }).body).messages;
    const contract = sent[sent.length - 1];
    expect(contract.role).toBe('system');
    expect(contract.content).toContain('scored by the judge template');
    expect(contract.content).toContain('never copy them into a rewrite');
  });

  it('404s for an optimizer prompt belonging to another team', async () => {
    const { agent: agentA } = await authedAgent(app);
    const { agent: agentB } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agentB);
    const foreign = (await agentA.post('/api/v1/prompts').send({ name: 'theirs' }).expect(201)).body;

    await agentB
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', optimizer_prompt_id: foreign.id })
      .expect(404);
  });

  it('400s when judge_model is missing: there is no default judge', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const res = await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'] })
      .expect(400);

    expect(JSON.stringify(res.body)).toContain('judge_model');
    expect(await prisma.experimentRun.count()).toBe(0);
  });

  it('400s for a judge_model the team has not registered, before any run exists', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const res = await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'not-a-registered-model' })
      .expect(400);

    expect(JSON.stringify(res.body)).toContain("Model 'not-a-registered-model' is not registered");
    expect(await prisma.experimentRun.count()).toBe(0);
  });

  it('draft_count above the hard cap (6) is rejected with a 422', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 10 })
      .expect(422);
  });

  it('returns 404 for a cross-team promptId', async () => {
    const { agent: agentA } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agentA);

    const { agent: agentB } = await authedAgent(app);
    await agentB
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini' })
      .expect(404);
  });

  it('processOptimize rejects a foreign-team promptId even when the run itself is owned by the caller\'s team (defense-in-depth pre-check)', async () => {
    // The HTTP path can never actually reach processOptimize with a foreign
    // promptId -- OptimizeService.startOptimize already verifies ownership
    // before enqueueing (see the previous test). This test instead calls
    // processOptimize directly with a hand-built OptimizeJobData to prove its
    // OWN pre-check (mirroring RunsService.resolveGrid's) is what would catch
    // a cross-tenant promptId if that upstream guarantee were ever broken by
    // a future change -- not merely relying on the later
    // versionsRepo.findByIdForTeam catch, which would also (coincidentally)
    // 404 here since team B's production version does not belong to team A.
    const { agent: agentA, teamId: teamIdA, userId: userIdA } = await authedAgent(app);
    const { promptId: promptIdA, datasetId: datasetIdA } = await arrangeOptimizeBasics(agentA);

    const { agent: agentB } = await authedAgent(app);
    const { promptId: promptIdB } = await arrangeOptimizeBasics(agentB);

    mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'irrelevant {{ name }}' }], rationale: 'n/a' }]),
    );

    const run = (
      await agentA
        .post(`/api/v1/prompts/${promptIdA}/optimize`)
        .send({ dataset_id: datasetIdA, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1 })
        .expect(202)
    ).body;
    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });

    await expect(
      processOptimize({
        teamId: teamIdA,
        userId: userIdA,
        promptId: promptIdB, // belongs to team B, not teamIdA
        experimentId: runRow!.experimentId,
        runId: run.run_id,
        datasetId: datasetIdA,
        models: ['gpt-4o-mini'],
        judgeModel: 'gpt-4o-mini',
      draftCount: 1,
      }),
    ).rejects.toThrow(`Prompt ${promptIdB} not found`);
  });

  it('processCell renders and records a candidate cell from the optimizer grid (E6 Task 4)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'third person' },
        { messages: [{ role: 'system', content: 'Reply re {{ name }}, no first person' }], rationale: 'no I' },
      ]),
    );

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
        .expect(202)
    ).body;

    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: (await prisma.experimentRun.findUnique({ where: { id: run.run_id } }))!.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 2,
    });

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const grid = runRow!.grid as unknown as FrozenGridCell[];
    const candidateCell = grid.find((c) => c.variantKind === 'candidate' && c.variantLabel === 'candidate-A');
    expect(candidateCell).toBeDefined();
    expect(candidateCell!.promptCandidateId).toBeDefined();

    const candidateA = await prisma.promptCandidate.findUnique({ where: { id: candidateCell!.promptCandidateId! } });
    expect(candidateA!.label).toBe('candidate-A');

    const exampleSnapshot = runRow!.exampleSnapshot as unknown as FrozenExample[];
    const firstExample = exampleSnapshot[0]!;

    // Fresh response for the CELL's own gateway call (distinct from the
    // optimizer's canned response above) — proves the assertions below read
    // the request this call actually sent, not a stale response body.
    mockFetchOnce(CANNED_CELL_OPENAI);

    await processCell({
      teamId,
      runId: run.run_id,
      cellKey: candidateCell!.cellKey,
      variantKind: 'candidate',
      promptCandidateId: candidateCell!.promptCandidateId,
      variantLabel: candidateCell!.variantLabel,
      model: candidateCell!.model,
      exampleId: firstExample.exampleId,
    });

    const result = await prisma.evalResult.findFirst({
      where: {
        experimentRunId: run.run_id,
        variantLabel: 'candidate-A',
        model: 'gpt-4o-mini',
        datasetExampleId: firstExample.exampleId,
      },
    });
    expect(result).not.toBeNull();
    expect(result!.variantKind).toBe('candidate');
    expect(result!.promptCandidateId).toBe(candidateA!.id);
    expect(result!.promptVersionId).toBeNull();
    expect(result!.output).not.toBeNull();

    // Prove the CANDIDATE's own template (not the production template, which
    // never mentions "third person") was actually rendered and sent to the
    // gateway for this cell.
    const fetchMock = global.fetch as unknown as jest.Mock;
    const lastCall = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]!;
    const sentBody = JSON.parse((lastCall[1] as RequestInit).body as string);
    expect(JSON.stringify(sentBody.messages)).toContain('third person');
    expect(JSON.stringify(sentBody.messages)).toContain('Al');
  });

  it('includes a prompt-mismatch warning but still starts the run when the dataset was built from a different prompt', async () => {
    const { agent, teamId } = await authedAgent(app);
    const credId = await createConnection(agent);
    await registerModel(agent, credId);

    // Prompt A: the one the dataset's feedback actually came from.
    const promptA = (await agent.post('/api/v1/prompts').send({ name: 'prompt-a' }).expect(201)).body;
    await agent
      .post(`/api/v1/prompts/${promptA.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'Say hi to {{ name }}' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${promptA.id}/aliases/production/promote`).send({ version_number: 1 }).expect(200);

    mockFetchOnce(CANNED_CELL_OPENAI);
    await agent
      .post('/api/v1/gateway/chat/completions')
      .set('x-capture-payloads', 'true')
      .send({ model: 'gpt-4o-mini', prompt: { name: 'prompt-a', alias: 'production', variables: { name: 'Al' } } })
      .expect(200);

    const trace = await prisma.trace.findFirst({ where: { teamId } });
    const fb = (
      await agent.post(`/api/v1/traces/${trace!.id}/feedback`).send({ rating: -1, comment: 'too curt' }).expect(201)
    ).body;
    const dataset = (
      await agent
        .post('/api/v1/datasets/from-feedback')
        .send({ name: 'from-prompt-a', feedback_ids: [fb.id] })
        .expect(201)
    ).body;

    // Prompt B: what we're about to (wrongly) optimize with prompt A's feedback.
    const promptB = (await agent.post('/api/v1/prompts').send({ name: 'prompt-b' }).expect(201)).body;
    await agent
      .post(`/api/v1/prompts/${promptB.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'Greet {{ name }}' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${promptB.id}/aliases/production/promote`).send({ version_number: 1 }).expect(200);

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptB.id}/optimize`)
        .send({ dataset_id: dataset.id, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini' })
        .expect(202)
    ).body;

    expect(run.status).toBe('queued');
    expect(run.prompt_mismatch_warning.mismatched_prompts).toEqual([
      { prompt_id: promptA.id, name: 'prompt-a', example_count: 1 },
    ]);
  });

  it('omits the mismatch warning when the dataset has no prompt-sourced examples', async () => {
    // arrangeOptimizeBasics adds its examples via POST /datasets/:id/examples
    // (manual examples), so every sourcePromptVersionId is null — this only
    // exercises checkPromptMismatch's early `versionIds.length === 0` return,
    // not the "examples matched the target prompt" branch. See the next test
    // for that branch.
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini' })
        .expect(202)
    ).body;

    expect(run.prompt_mismatch_warning).toBeUndefined();
  });

  it('omits the mismatch warning when the dataset was built from feedback on the same prompt being optimized', async () => {
    const { agent, teamId } = await authedAgent(app);
    const credId = await createConnection(agent);
    await registerModel(agent, credId);

    // Prompt A: both the feedback's source AND the optimize target — so
    // every example's sourcePromptVersionId resolves to promptId === targetPromptId,
    // exercising checkPromptMismatch's `info.promptId === targetPromptId -> continue` branch.
    const promptA = (await agent.post('/api/v1/prompts').send({ name: 'prompt-a-self' }).expect(201)).body;
    await agent
      .post(`/api/v1/prompts/${promptA.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'Say hi to {{ name }}' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${promptA.id}/aliases/production/promote`).send({ version_number: 1 }).expect(200);

    mockFetchOnce(CANNED_CELL_OPENAI);
    await agent
      .post('/api/v1/gateway/chat/completions')
      .set('x-capture-payloads', 'true')
      .send({ model: 'gpt-4o-mini', prompt: { name: 'prompt-a-self', alias: 'production', variables: { name: 'Al' } } })
      .expect(200);

    const trace = await prisma.trace.findFirst({ where: { teamId } });
    const fb = (
      await agent.post(`/api/v1/traces/${trace!.id}/feedback`).send({ rating: -1, comment: 'too curt' }).expect(201)
    ).body;
    const dataset = (
      await agent
        .post('/api/v1/datasets/from-feedback')
        .send({ name: 'from-prompt-a-self', feedback_ids: [fb.id] })
        .expect(201)
    ).body;

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptA.id}/optimize`)
        .send({ dataset_id: dataset.id, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini' })
        .expect(202)
    ).body;

    expect(run.prompt_mismatch_warning).toBeUndefined();
  });

  it('resolves the baseline via a named alias, not a hardcoded production, and labels the grid cell with it', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    // Move `staging` to a second version that differs from `production` (still v1).
    await agent
      .post(`/api/v1/prompts/${promptId}/versions`)
      .send({ messages: [{ role: 'system', content: 'Answer as {{ name }}, staging edition' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${promptId}/aliases/staging/promote`).send({ version_number: 2 }).expect(200);

    mockFetchOnce(cannedOptimizer([{ messages: [{ role: 'system', content: 'Rewritten for {{ name }}' }], rationale: 'x' }]));

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1, alias: 'staging' })
        .expect(202)
    ).body;

    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: runRowBefore!.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 1,
      alias: 'staging',
    });

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const grid = runRow!.grid as unknown as FrozenGridCell[];
    expect(grid.some((c) => c.variantLabel === 'staging')).toBe(true);
    expect(grid.some((c) => c.variantLabel === 'production')).toBe(false);
  });

  it('defaults to the production alias (not latest) when no alias is given, even if a newer version was committed since', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);

    // v2 committed, but production alias still points at v1 — the default
    // must resolve to production (v1), not silently follow "latest" to v2.
    // This is the exact scenario FAQ Q21 fixed: a plain "latest" default
    // would otherwise pick whatever the user just committed, which is the
    // single most common version to be testing, and silently drop the
    // baseline cell entirely when that version is also the one under test.
    await agent
      .post(`/api/v1/prompts/${promptId}/versions`)
      .send({ messages: [{ role: 'system', content: 'Answer as {{ name }}, v2' }] })
      .expect(201);

    mockFetchOnce(cannedOptimizer([{ messages: [{ role: 'system', content: 'Rewritten for {{ name }}' }], rationale: 'x' }]));

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 1 })
        .expect(202)
    ).body;

    const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    await processOptimize({
      teamId,
      userId,
      promptId,
      experimentId: runRowBefore!.experimentId,
      runId: run.run_id,
      datasetId,
      models: ['gpt-4o-mini'],
      judgeModel: 'gpt-4o-mini',
      draftCount: 1,
    });

    const runRow = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    const grid = runRow!.grid as unknown as FrozenGridCell[];
    expect(grid.some((c) => c.variantLabel === 'production')).toBe(true);
    expect(grid.some((c) => c.variantLabel === 'v2')).toBe(false);
  });

  it('grades with a custom judge prompt: its version is frozen on the run, the report and every cell job', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const judgePrompt = (await agent.post('/api/v1/prompts').send({ name: 'house-judge' }).expect(201)).body;
    const judgeV1 = (
      await agent
        .post(`/api/v1/prompts/${judgePrompt.id}/versions`)
        .send({
          messages: [
            { role: 'system', content: 'Score 100 only when every rubric item holds: {{ criteria }}' },
            { role: 'user', content: 'Answer to grade: {{ output }}' },
          ],
        })
        .expect(201)
    ).body;
    await getOptimizeQueue().obliterate({ force: true });
    await getCellsQueue().obliterate({ force: true });

    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({
          dataset_id: datasetId,
          models: ['gpt-4o-mini'],
          judge_model: 'gpt-4o-mini',
          judge_prompt_id: judgePrompt.id,
          draft_count: 1,
        })
        .expect(202)
    ).body;

    const runRow = await prisma.experimentRun.findUniqueOrThrow({ where: { id: run.run_id } });
    expect(runRow.judgePromptVersionId).toBe(judgeV1.id);
    const report = (await agent.get(`/api/v1/runs/${run.run_id}/report`).expect(200)).body;
    expect(report.judge).toEqual({ model: 'gpt-4o-mini', promptVersionId: judgeV1.id });

    // A judge version promoted after the run started must not change how it grades.
    await agent
      .post(`/api/v1/prompts/${judgePrompt.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'V2 judge: {{ output }}' }] })
      .expect(201);
    await agent.post(`/api/v1/prompts/${judgePrompt.id}/aliases/production/promote`).send({ version_number: 2 }).expect(200);

    const [optimizeJob] = (await getOptimizeQueue().getJobs(['waiting'])).filter((j) => j.data.runId === run.run_id);
    expect(optimizeJob!.data.judgePromptVersionId).toBe(judgeV1.id);

    const spy = mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'r' }]),
    );
    await processOptimize(optimizeJob!.data);

    // The optimizer is shown the frozen v1 rubric, so its rewrites aim at what will grade them.
    const sent = JSON.stringify(JSON.parse((spy.mock.calls[0][1] as { body: string }).body).messages);
    expect(sent).toContain('Score 100 only when every rubric item holds');
    expect(sent).not.toContain('V2 judge');

    const cellJobs = (await getCellsQueue().getJobs(['waiting', 'prioritized', 'delayed', 'waiting-children'])).filter(
      (j) => j.data.runId === run.run_id,
    );
    // 1 candidate + 1 baseline, x 2 examples.
    expect(cellJobs.length).toBe(4);
    expect(cellJobs.every((j) => j.data.judgePromptVersionId === judgeV1.id)).toBe(true);
  });

  it('400s for a judge prompt belonging to another team, before any run exists', async () => {
    const { agent: agentA } = await authedAgent(app);
    const { agent: agentB } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agentB);
    const foreign = (await agentA.post('/api/v1/prompts').send({ name: 'their-judge' }).expect(201)).body;
    await agentA
      .post(`/api/v1/prompts/${foreign.id}/versions`)
      .send({ messages: [{ role: 'user', content: 'Grade {{ output }}' }] })
      .expect(201);

    const res = await agentB
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', judge_prompt_id: foreign.id })
      .expect(400);

    expect(JSON.stringify(res.body)).toContain('judge_prompt_id');
    expect(await prisma.experimentRun.count()).toBe(0);
  });

  it('400s for a judge prompt with no committed version, since every judge call would fail', async () => {
    const { agent } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const empty = (await agent.post('/api/v1/prompts').send({ name: 'empty-judge' }).expect(201)).body;

    const res = await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', judge_prompt_id: empty.id })
      .expect(400);

    expect(JSON.stringify(res.body)).toContain('no committed version');
    expect(await prisma.experimentRun.count()).toBe(0);
  });
});

/**
 * Drafts one optimize run (2 candidates) against an already-arranged
 * prompt + dataset, and returns the run id + `candidate-A`'s row (queried
 * straight from Prisma — promoting a candidate never depends on its cells
 * having been scored, only on the drafted row existing). Split out from
 * {@link arrangeOptimizeRunWithCandidate} so a test can draft a SECOND run
 * against the same prompt/dataset without re-registering the gateway
 * model (registering the same publicName twice for one team 500s). Module-level
 * (not nested in a single `describe`) so both the promote (E6 Task 5) and
 * candidate-detail (E7 Task 5) test blocks can reuse it.
 */
async function draftOptimizeRun(
  agent: ReturnType<typeof request.agent>,
  teamId: string,
  userId: string,
  promptId: string,
  datasetId: string,
): Promise<{ runId: string; candidateId: string }> {
  mockFetchOnce(
    cannedOptimizer([
      { messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'third person' },
      { messages: [{ role: 'system', content: 'Reply re {{ name }}, no first person' }], rationale: 'no I' },
    ]),
  );

  const run = (
    await agent
      .post(`/api/v1/prompts/${promptId}/optimize`)
      .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
      .expect(202)
  ).body;

  const runRowBefore = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });

  await processOptimize({
    teamId,
    userId,
    promptId,
    experimentId: runRowBefore!.experimentId,
    runId: run.run_id,
    datasetId,
    models: ['gpt-4o-mini'],
    judgeModel: 'gpt-4o-mini',
      draftCount: 2,
  });

  const candidateA = await prisma.promptCandidate.findFirst({
    where: { experimentRunId: run.run_id, label: 'candidate-A' },
  });

  return { runId: run.run_id, candidateId: candidateA!.id };
}

/**
 * Arranges a prompt + dataset (`arrangeOptimizeBasics`) and drafts one
 * optimize run against them, returning everything a promote test needs.
 */
async function arrangeOptimizeRunWithCandidate(
  agent: ReturnType<typeof request.agent>,
  teamId: string,
  userId: string,
): Promise<{ promptId: string; runId: string; candidateId: string }> {
  const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
  const { runId, candidateId } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);
  return { promptId, runId, candidateId };
}

describe('POST /runs/:id/promote (E6 Task 5)', () => {

  it('promotes a candidate: creates version N+1 with its messages and moves production alias', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const candidateRow = await prisma.promptCandidate.findUnique({ where: { id: candidateId } });

    const before = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;

    const res = await agent
      .post(`/api/v1/runs/${runId}/promote`)
      .send({ prompt_candidate_id: candidateId })
      .expect(200);

    expect(res.body.version.versionNumber).toBe(2);
    expect(res.body.version.messages).toEqual(candidateRow!.messages);

    const after = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(after.data.length).toBe(before.data.length + 1); // a new immutable version

    const prod = (await agent.get(`/api/v1/prompts/${promptId}/aliases`).expect(200)).body.find(
      (a: { alias: string }) => a.alias === 'production',
    );
    expect(prod.versionNumber).toBe(res.body.version.versionNumber);
  });

  // A rewrite replaces the template, not the model choice: callers that run the prompt
  // without naming a model rely on the version's default model.
  it('keeps the baseline version\'s default model on the promoted version', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    await agent
      .post(`/api/v1/prompts/${promptId}/versions`)
      .send({ messages: [{ role: 'system', content: 'Answer as {{ name }}' }], model: 'gpt-4o-mini' })
      .expect(201);
    await agent.post(`/api/v1/prompts/${promptId}/aliases/production/promote`).send({ version_number: 2 }).expect(200);
    const { runId, candidateId } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);

    const res = await agent
      .post(`/api/v1/runs/${runId}/promote`)
      .send({ prompt_candidate_id: candidateId })
      .expect(200);

    expect(res.body.version.versionNumber).toBe(3);
    expect(res.body.version.model).toBe('gpt-4o-mini');
  });

  it('promotes to a non-default alias when one is given', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const res = await agent
      .post(`/api/v1/runs/${runId}/promote`)
      .send({ prompt_candidate_id: candidateId, alias: 'staging' })
      .expect(200);

    expect(res.body.alias.alias).toBe('staging');

    const staging = (await agent.get(`/api/v1/prompts/${promptId}/aliases`).expect(200)).body.find(
      (a: { alias: string }) => a.alias === 'staging',
    );
    expect(staging.versionNumber).toBe(res.body.version.versionNumber);

    // production is untouched by a staging promote
    const prod = (await agent.get(`/api/v1/prompts/${promptId}/aliases`).expect(200)).body.find(
      (a: { alias: string }) => a.alias === 'production',
    );
    expect(prod.versionNumber).toBe(1);
  });

  it('403 without promote-right; no version created', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const before = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;

    // Downgrade this same session's own membership to 'viewer' — same
    // pattern `aliases.test.ts` uses for its promote-right 403 test, since a
    // real second-user invite flow is not needed to exercise the guard.
    await prisma.teamMember.update({
      where: { userId_teamId: { userId, teamId } },
      data: { role: 'viewer' },
    });

    const res = await agent
      .post(`/api/v1/runs/${runId}/promote`)
      .send({ prompt_candidate_id: candidateId })
      .expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');

    const after = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(after.data.length).toBe(before.data.length);
  });

  it('no auto-promotion: after a completed optimize run with no promote call, production alias is unchanged', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const prod = (await agent.get(`/api/v1/prompts/${promptId}/aliases`).expect(200)).body.find(
      (a: { alias: string }) => a.alias === 'production',
    );
    expect(prod.versionNumber).toBe(1); // still v1 — optimize alone never moves an alias

    const versions = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(versions.data.length).toBe(1); // no version was created by drafting candidates either
  });

  it('team B cannot promote team A\'s candidate via team A\'s run — 404', async () => {
    const { agent: agentA, teamId: teamIdA, userId: userIdA } = await authedAgent(app);
    const { runId: runIdA, candidateId: candidateIdA } = await arrangeOptimizeRunWithCandidate(agentA, teamIdA, userIdA);

    const { agent: agentB } = await authedAgent(app);
    const res = await agentB
      .post(`/api/v1/runs/${runIdA}/promote`)
      .send({ prompt_candidate_id: candidateIdA })
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('a candidate drafted for a different run (same team) cannot be promoted through this run\'s id — 404', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId: runId1 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);
    const { candidateId: candidateId2 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);

    // candidateId2 belongs to the SECOND optimize run, not runId1
    const res = await agent
      .post(`/api/v1/runs/${runId1}/promote`)
      .send({ prompt_candidate_id: candidateId2 })
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

// phase-5 FAQ Q58: test a candidate in the team's own pipeline before promoting it.
describe('POST /runs/:id/candidates/:candidateId/commit', () => {
  it('commits once without moving an alias; a pinned render runs it; promote reuses that version', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);
    const aliasVersion = async (alias: string): Promise<number> =>
      (await agent.get(`/api/v1/prompts/${promptId}/aliases`).expect(200)).body.find(
        (a: { alias: string }) => a.alias === alias,
      ).versionNumber;

    const first = await agent.post(`/api/v1/runs/${runId}/candidates/${candidateId}/commit`).expect(201);
    expect(first.body.created).toBe(true);
    expect(first.body.promptName).toBe('greeting');
    expect(first.body.version.versionNumber).toBe(2);
    expect(first.body.version.messages[0].content).toBe('Answer about {{ name }} in third person');
    expect(await aliasVersion('production')).toBe(1);
    expect(await aliasVersion('staging')).toBe(1);

    // A second click returns the same version instead of a copy.
    const second = await agent.post(`/api/v1/runs/${runId}/candidates/${candidateId}/commit`).expect(200);
    expect(second.body.created).toBe(false);
    expect(second.body.version.id).toBe(first.body.version.id);
    const detail = await agent.get(`/api/v1/runs/${runId}/candidates/${candidateId}`).expect(200);
    expect(detail.body.versionNumber).toBe(2);

    // The team's app asks for production and pins the candidate's version.
    const rendered = await agent
      .post('/api/v1/prompts/greeting/production/render')
      .send({ variables: { name: 'Al' }, version: first.body.version.versionNumber })
      .expect(200);
    expect(rendered.body.messages[0].content).toBe('Answer about Al in third person');

    // Promoting afterwards ships the version that was tested, not a new copy of it.
    const promoted = await agent
      .post(`/api/v1/runs/${runId}/promote`)
      .send({ prompt_candidate_id: candidateId })
      .expect(200);
    expect(promoted.body.version.id).toBe(first.body.version.id);
    expect(await aliasVersion('production')).toBe(2);
    const versions = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(versions.data.length).toBe(2);
  });

  it('leaves one version when commits and a promote of one candidate arrive together', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const responses = await Promise.all([
      agent.post(`/api/v1/runs/${runId}/candidates/${candidateId}/commit`),
      agent.post(`/api/v1/runs/${runId}/candidates/${candidateId}/commit`),
      agent.post(`/api/v1/runs/${runId}/candidates/${candidateId}/commit`),
      agent.post(`/api/v1/runs/${runId}/promote`).send({ prompt_candidate_id: candidateId }),
    ]);

    const ids = new Set(responses.map((res) => res.body.version.id));
    expect(ids.size).toBe(1);
    expect(responses.slice(0, 3).filter((res) => res.body.created).length).toBeLessThanOrEqual(1);
    const versions = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(versions.data.length).toBe(2);
  });

  it('commits once when more callers than the connection pool holds commit at the same moment', async () => {
    const ctx = await signupTestUser(app);
    const agent = request.agent(app);
    agent.set('Cookie', ctx.cookie);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, ctx.teamId, ctx.userId);
    // The arrange step fakes the optimizer's model call through fetch; these
    // requests need the real one.
    jest.restoreAllMocks();

    // Prisma's default pool is 2 x CPUs + 1. Every caller waiting on the candidate's
    // lock holds a pooled connection, so the caller that gets the lock must commit on
    // that same connection: asking the pool for a second one waits behind all of them.
    // The test holds the lock until the callers have queued up, so they always do.
    // One listening server, because supertest's server per request resets
    // connections at this many requests before any reaches the API.
    const callers = 60;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const locked = new Promise<void>((onLocked) => {
      void prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM prompt_candidates WHERE id = ${candidateId}::uuid FOR UPDATE`;
          onLocked();
          await released;
        },
        { timeout: 30_000 },
      );
    });
    await locked;
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const calls = Array.from({ length: callers }, async () => {
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/runs/${runId}/candidates/${candidateId}/commit`, {
          method: 'POST',
          headers: { cookie: ctx.cookie },
        });
        return { status: res.status, body: (await res.json()) as { created?: boolean; version?: { id: string } } };
      });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      release();
      const responses = await Promise.all(calls);

      expect(responses.map((res) => res.status).filter((status) => status >= 300)).toEqual([]);
      expect(new Set(responses.map((res) => res.body.version?.id)).size).toBe(1);
      expect(responses.filter((res) => res.body.created).length).toBe(1);
    } finally {
      release();
      await new Promise((resolve) => server.close(resolve));
    }
    const versions = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(versions.data.length).toBe(2);
  }, 60_000);

  it('indexes prompt_candidates.version_id, so deleting versions does not scan every candidate', async () => {
    // ON DELETE SET NULL looks up the candidates of each deleted version. Postgres
    // indexes the referenced side of a foreign key, never the referencing one.
    const indexes = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'prompt_candidates'`;
    expect(indexes.some((i) => /\(version_id\)/.test(i.indexdef))).toBe(true);
  });

  it('403s for a viewer and 404s for another run\'s candidate, committing nothing', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId: runId1 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);
    const { candidateId: candidateId2 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);

    const wrongRun = await agent.post(`/api/v1/runs/${runId1}/candidates/${candidateId2}/commit`).expect(404);
    expect(wrongRun.body.error.code).toBe('NOT_FOUND');

    await prisma.teamMember.update({ where: { userId_teamId: { userId, teamId } }, data: { role: 'viewer' } });
    await agent.post(`/api/v1/runs/${runId1}/candidates/${candidateId2}/commit`).expect(403);

    const versions = (await agent.get(`/api/v1/prompts/${promptId}/versions`).expect(200)).body;
    expect(versions.data.length).toBe(1);
  });
});

describe('GET /runs/:id/candidates/:candidateId (E7 Task 5)', () => {
  it('returns the candidate\'s real messages/rationale (happy path)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    const candidateRow = await prisma.promptCandidate.findUnique({ where: { id: candidateId } });

    const res = await agent.get(`/api/v1/runs/${runId}/candidates/${candidateId}`).expect(200);

    expect(res.body.id).toBe(candidateId);
    expect(res.body.promptId).toBe(promptId);
    expect(res.body.messages).toEqual(candidateRow!.messages);
    expect(res.body.rationale).toBe(candidateRow!.rationale);
    expect(res.body.label).toBe('candidate-A');
    expect(res.body.createdAt).toBeDefined();
  });

  it('does not require promote-right — a viewer can read a candidate', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { runId, candidateId } = await arrangeOptimizeRunWithCandidate(agent, teamId, userId);

    // Downgrade this same session's own membership to 'viewer' — same
    // pattern the promote 403 test above uses.
    await prisma.teamMember.update({
      where: { userId_teamId: { userId, teamId } },
      data: { role: 'viewer' },
    });

    await agent.get(`/api/v1/runs/${runId}/candidates/${candidateId}`).expect(200);
  });

  it('team B cannot read team A\'s candidate via team A\'s run — 404', async () => {
    const { agent: agentA, teamId: teamIdA, userId: userIdA } = await authedAgent(app);
    const { runId: runIdA, candidateId: candidateIdA } = await arrangeOptimizeRunWithCandidate(agentA, teamIdA, userIdA);

    const { agent: agentB } = await authedAgent(app);
    const res = await agentB.get(`/api/v1/runs/${runIdA}/candidates/${candidateIdA}`).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('a candidate drafted for a different run (same team) 404s through this run\'s id', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId: runId1 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);
    const { candidateId: candidateId2 } = await draftOptimizeRun(agent, teamId, userId, promptId, datasetId);

    // candidateId2 belongs to the SECOND optimize run, not runId1
    const res = await agent.get(`/api/v1/runs/${runId1}/candidates/${candidateId2}`).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('what an optimize run records before and while it drafts', () => {
  /** Starts an optimize run and returns its id and experiment id, without drafting. */
  async function startOptimize(
    agent: ReturnType<typeof request.agent>,
    promptId: string,
    datasetId: string,
  ): Promise<{ runId: string; experimentId: string }> {
    const run = (
      await agent
        .post(`/api/v1/prompts/${promptId}/optimize`)
        .send({ dataset_id: datasetId, models: ['gpt-4o-mini'], judge_model: 'gpt-4o-mini', draft_count: 2 })
        .expect(202)
    ).body;
    const row = await prisma.experimentRun.findUnique({ where: { id: run.run_id } });
    return { runId: run.run_id, experimentId: row!.experimentId };
  }

  it('reads as an optimize run while queued, and after failing before drafting (issue #684)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId, experimentId } = await startOptimize(agent, promptId, datasetId);

    // Queued: the grid is still the empty placeholder.
    expect((await agent.get(`/api/v1/runs/${runId}`).expect(200)).body.kind).toBe('optimize');
    expect((await agent.get('/api/v1/runs').expect(200)).body.data[0].kind).toBe('optimize');

    mockFetchOnce(cannedOptimizer([{ messages: [{ role: 'system', content: 'broken {{ unclosed' }], rationale: 'x' }]));
    await processOptimize({
      teamId, userId, promptId, experimentId, runId, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 2,
    });

    const detail = (await agent.get(`/api/v1/runs/${runId}`).expect(200)).body;
    expect(detail.status).toBe('failed');
    expect(detail.kind).toBe('optimize');
  });

  it('keeps the reasons rewrites were rejected when others survive (issue #686)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId, experimentId } = await startOptimize(agent, promptId, datasetId);

    mockFetchOnce(
      cannedOptimizer([
        { messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'kept' },
        { messages: [{ role: 'system', content: 'Answer in third person' }], rationale: 'dropped a variable' },
      ]),
    );
    await processOptimize({
      teamId, userId, promptId, experimentId, runId, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 2,
    });

    expect(await prisma.promptCandidate.count({ where: { experimentRunId: runId } })).toBe(1);
    const detail = (await agent.get(`/api/v1/runs/${runId}`).expect(200)).body;
    expect(detail.optimizerRejections).toHaveLength(1);
    expect(detail.optimizerRejections[0]).toContain('candidate 2');
    const report = (await agent.get(`/api/v1/runs/${runId}/report`).expect(200)).body;
    expect(report.optimizerRejections).toEqual(detail.optimizerRejections);
  });

  it('keeps grading against the frozen feedback when the dataset is edited after drafting (issue #693 repro)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    await agent.patch(`/api/v1/datasets/${datasetId}`).send({ overall_feedback: 'A' }).expect(200);
    const { runId, experimentId } = await startOptimize(agent, promptId, datasetId);

    mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'r' }]),
    );
    await processOptimize({
      teamId, userId, promptId, experimentId, runId, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 2,
    });
    await agent.patch(`/api/v1/datasets/${datasetId}`).send({ overall_feedback: 'B' }).expect(200);

    // A re-judge reads this snapshot first and only falls back to the live dataset when it is null.
    const run = await prisma.experimentRun.findUnique({ where: { id: runId } });
    expect(run!.gradingSnapshot).toEqual({ overallFeedback: 'A' });
  });

  it('still drafts when its dataset is deleted while the job is queued', async () => {
    // The run froze the examples and the overall feedback when it started, so the
    // worker needs nothing from the live dataset row.
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    const { runId, experimentId } = await startOptimize(agent, promptId, datasetId);
    await agent.delete(`/api/v1/datasets/${datasetId}`).expect(200);

    mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'r' }]),
    );
    await processOptimize({
      teamId, userId, promptId, experimentId, runId, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 2,
    });

    expect(await prisma.promptCandidate.count({ where: { experimentRunId: runId } })).toBe(1);
  });

  it('freezes the overall feedback when the run starts, not when the worker drafts (issue #693)', async () => {
    const { agent, teamId, userId } = await authedAgent(app);
    const { promptId, datasetId } = await arrangeOptimizeBasics(agent);
    await agent.patch(`/api/v1/datasets/${datasetId}`).send({ overall_feedback: 'FEEDBACK AT START' }).expect(200);
    const { runId, experimentId } = await startOptimize(agent, promptId, datasetId);

    const atStart = await prisma.experimentRun.findUnique({ where: { id: runId } });
    expect(atStart!.gradingSnapshot).toEqual({ overallFeedback: 'FEEDBACK AT START' });

    // Edited while the job waits in the queue.
    await agent.patch(`/api/v1/datasets/${datasetId}`).send({ overall_feedback: 'EDITED WHILE QUEUED' }).expect(200);

    const fetchSpy = mockFetchOnce(
      cannedOptimizer([{ messages: [{ role: 'system', content: 'Answer about {{ name }} in third person' }], rationale: 'r' }]),
    );
    await processOptimize({
      teamId, userId, promptId, experimentId, runId, datasetId,
      models: ['gpt-4o-mini'], judgeModel: 'gpt-4o-mini', draftCount: 2,
    });

    const optimizerBody = JSON.stringify(fetchSpy.mock.calls[0]![1]!.body);
    expect(optimizerBody).toContain('FEEDBACK AT START');
    expect(optimizerBody).not.toContain('EDITED WHILE QUEUED');
    const after = await prisma.experimentRun.findUnique({ where: { id: runId } });
    expect(after!.gradingSnapshot).toEqual({ overallFeedback: 'FEEDBACK AT START' });
    const cellJobs = await getCellsQueue().getJobs(['waiting', 'delayed', 'waiting-children']);
    const mine = cellJobs.filter((j) => j.data.runId === runId);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((j) => j.data.overallFeedback === 'FEEDBACK AT START')).toBe(true);
  });
});
