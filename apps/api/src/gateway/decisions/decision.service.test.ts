import { randomUUID } from 'node:crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent } from '../../test-utils';
import { startFakeProvider, type FakeProvider } from '../../test-utils/fake-provider';
import { DecisionService, decisionsUrl } from './decision.service';

const app = createApp();
const decisions = new DecisionService();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

async function arrange(
  provider: 'openai_compatible' | 'anthropic' = 'openai_compatible',
  baseUrl?: string,
  prices: { inputPricePerM?: number; outputPricePerM?: number } = {},
) {
  const { agent, teamId } = await authedAgent(app);
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send(
      provider === 'anthropic'
        ? { provider: 'anthropic', label: 'claude', apiKey: 'sk-ant-0000000000AB12', config: {} }
        : { provider: 'openai_compatible', label: 'fake', apiKey: 'sk-fake-00000000000AB12', config: { base_url: baseUrl ?? fake.baseUrl } },
    )
    .expect(201);
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'decision', publicName: `dec-${randomUUID()}`, upstreamModel: 'typesafe/jev-1.14', credentialId: conn.body.id, ...prices })
    .expect(201);
  return { agent, teamId, modelId: model.body.id as string, publicName: model.body.publicName as string };
}

const STATE = 'Search query: capital of France\n\n[1] Paris is the capital of France.\n\n[2] Bananas are yellow.';
const QUESTIONS = { c1: 'Does passage [1] answer the query?', c2: 'Does passage [2] answer the query?' };

describe('decisionsUrl', () => {
  it('swaps a trailing /v1 or /v1/ and refuses anything else', () => {
    expect(decisionsUrl('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/alpha/decisions');
    expect(decisionsUrl('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/alpha/decisions');
    expect(decisionsUrl('https://openrouter.ai/api')).toBeNull();
    expect(decisionsUrl('https://x.test/v1/chat')).toBeNull();
  });
});

describe('DecisionService', () => {
  it('probe refuses a base_url that does not end in /v1', async () => {
    const { teamId, modelId } = await arrange('openai_compatible', fake.baseUrl.replace(/\/v1$/, '/other'));
    await expect(decisions.probe(teamId, modelId)).rejects.toMatchObject({ statusCode: 400, code: 'DECISIONS_UNSUPPORTED' });
    expect(fake.decisionRequests).toHaveLength(0);
  });

  it('is 502 DECISIONS_FAILED and logs that code when an answer lacks a question id', async () => {
    const { teamId, modelId } = await arrange();
    fake.onDecide(() => ({ c1: 0.9 }));
    await expect(decisions.judge({ teamId }, modelId, STATE, QUESTIONS)).rejects.toMatchObject({ statusCode: 502, code: 'DECISIONS_FAILED' });
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'error', errorCode: 'DECISIONS_FAILED' });
  });

  it('charges a billed answer that lacked a probability to the budget, as it charges a success', async () => {
    const { agent, teamId, modelId } = await arrange();
    const budget = await agent.post('/api/v1/gateway/budgets').send({ virtualKeyId: null, period: 'month', limitUsd: 1 }).expect(201);
    fake.onDecide(() => ({ c1: 0.9 }));

    await expect(decisions.judge({ teamId }, modelId, STATE, QUESTIONS)).rejects.toMatchObject({ code: 'DECISIONS_FAILED' });

    // The provider answered, so it billed the call: the fake reports $0.000014112.
    const [row] = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(Number(row!.costUsd)).toBeCloseTo(0.000014112, 9);
    const after = await prisma.budget.findUniqueOrThrow({ where: { id: budget.body.id as string } });
    expect(after.spendUsd.toNumber()).toBeCloseTo(0.000014112, 9);
  });

  it('judges every question and records one usage row, leaving the span to the caller', async () => {
    const { teamId, modelId } = await arrange();

    const out = await decisions.judge({ teamId }, modelId, STATE, QUESTIONS);

    expect(out.probabilities).toEqual({ c1: 0.9, c2: 0.1 });
    expect(out.model).toBe('typesafe/jev-1.14-20261014');
    expect(out.costUsd).toBeCloseTo(0.000014112, 9);
    expect(fake.decisionRequests).toHaveLength(1);
    expect(fake.decisionRequests[0]).toMatchObject({
      model: 'typesafe/jev-1.14',
      state: STATE,
      auth: 'Bearer sk-fake-00000000000AB12',
      questions: { c1: { type: 'noul', instructions: QUESTIONS.c1 } },
    });
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: out.gatewayRequestId, status: 'success', promptTokens: 336 });
    expect(rows[0]!.meta).toEqual({ kind: 'decision', questions: 2 });
    expect(Number(rows[0]!.costUsd)).toBeCloseTo(0.000014112, 9);
    // What the caller's `decision` span needs, returned rather than written here.
    expect(out).toMatchObject({ publicName: expect.stringMatching(/^dec-/), provider: 'openai_compatible', inputTokens: 336, outputTokens: 38 });
  });

  it("costs the call at the team's prices when both are set, else at the provider's reported cost", async () => {
    // 336 input and 38 output tokens (the fake's usage): 336 x $0.05/1M + 38 x $1/1M.
    const priced = await arrange('openai_compatible', undefined, { inputPricePerM: 0.05, outputPricePerM: 1 });
    const out = await decisions.judge({ teamId: priced.teamId }, priced.modelId, STATE, QUESTIONS);
    expect(out.costUsd).toBeCloseTo(0.0000548, 10);
    const [row] = await prisma.gatewayRequest.findMany({ where: { teamId: priced.teamId } });
    expect(row).toMatchObject({ promptTokens: 336, completionTokens: 38, totalTokens: 374 });
    expect(Number(row!.costUsd)).toBeCloseTo(0.0000548, 10);

    // One price blank: the team has not priced the model, so the provider's own cost stands.
    const half = await arrange('openai_compatible', undefined, { inputPricePerM: 0.05 });
    const halfOut = await decisions.judge({ teamId: half.teamId }, half.modelId, STATE, QUESTIONS);
    expect(halfOut.costUsd).toBeCloseTo(0.000014112, 9);
  });

  it('records an error row and maps the provider failure when the call fails', async () => {
    const { teamId, modelId } = await arrange();
    fake.onDecide(null);
    await expect(decisions.judge({ teamId }, modelId, STATE, QUESTIONS)).rejects.toMatchObject({ statusCode: 503, code: 'PROVIDER_ERROR' });
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('error');
  });

  it('probe passes on a working connection and refuses an Anthropic one', async () => {
    const ok = await arrange();
    await expect(decisions.probe(ok.teamId, ok.modelId)).resolves.toBeUndefined();

    const bad = await arrange('anthropic');
    await expect(decisions.probe(bad.teamId, bad.modelId)).rejects.toMatchObject({ statusCode: 400, code: 'DECISIONS_UNSUPPORTED' });

    fake.onDecide(null);
    await expect(decisions.probe(ok.teamId, ok.modelId)).rejects.toMatchObject({ statusCode: 400, code: 'DECISIONS_UNSUPPORTED' });
  });

  it("is 403 when the key's allow-list excludes the model", async () => {
    const { teamId, modelId, publicName } = await arrange();
    await expect(
      decisions.judge({ teamId, allowedModels: [`not-${publicName}`] }, modelId, STATE, QUESTIONS),
    ).rejects.toMatchObject({ statusCode: 403, code: 'MODEL_NOT_ALLOWED' });
    expect(fake.decisionRequests).toHaveLength(0);
  });
});
