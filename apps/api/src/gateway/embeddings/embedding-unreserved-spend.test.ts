import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, startFakeProvider, wordVector, type FakeProvider } from '../../test-utils';
import { drainEmailQueue, getEmailQueue } from '../../email/email.queue';
import { getMemoryTransport } from '../../email/memory.transport';
import { EmbeddingService } from './embedding.service';

const app = createApp();
const embeddings = new EmbeddingService();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(async () => {
  fake.reset();
  // Purge first: a leftover job from another suite would be delivered by this one's drain.
  await getEmailQueue().obliterate({ force: true });
  getMemoryTransport().reset();
});
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

/**
 * A team with a $1 monthly budget and an embedding model at $1000 per 1M tokens. The fake
 * counts one token per input, so each input costs exactly $0.001.
 */
async function arrange() {
  const owner = await authedAgent(app);
  const conn = await owner.agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai_compatible', label: 'fake', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
    .expect(201);
  const model = await owner.agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'embedding', publicName: `emb-${randomUUID().slice(0, 8)}`, upstreamModel: 'fake-embed', credentialId: conn.body.id, inputPricePerM: 1000 })
    .expect(201);
  const budget = await owner.agent.post('/api/v1/gateway/budgets').send({ virtualKeyId: null, period: 'month', limitUsd: 1 }).expect(201);
  return { owner, modelId: model.body.id as string, budgetId: budget.body.id as string };
}

describe('embeddings spend without a reservation', () => {
  it('records and charges the batches the provider billed before a later batch failed', async () => {
    const { owner, modelId, budgetId } = await arrange();
    // Batches of 64: requests 1 and 2 succeed (128 inputs billed), request 3 fails.
    fake.onEmbed((text) => (fake.embedRequests.length >= 3 ? null : wordVector(text)));
    const inputs = Array.from({ length: 130 }, (_, i) => `chunk ${i}`);

    await expect(embeddings.embed({ teamId: owner.teamId }, modelId, inputs)).rejects.toThrow();

    expect(fake.embedRequests).toHaveLength(3);
    const rows = await prisma.gatewayRequest.findMany({ where: { teamId: owner.teamId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'error', promptTokens: 128 });
    expect(rows[0]!.costUsd?.toNumber()).toBeCloseTo(0.128, 9);
    const budget = await prisma.budget.findUniqueOrThrow({ where: { id: budgetId } });
    expect(budget.spendUsd.toNumber()).toBeCloseTo(0.128, 9);
  });

  it('sends the 80% alert when embedding spend crosses it, and only once', async () => {
    const { owner, modelId, budgetId } = await arrange();
    await prisma.budget.update({ where: { id: budgetId }, data: { spendUsd: new Prisma.Decimal(0.79) } });

    // 20 inputs = $0.02: spend goes 79% -> 81%, then 81% -> 83%.
    const batch = Array.from({ length: 20 }, (_, i) => `doc ${i}`);
    await embeddings.embed({ teamId: owner.teamId }, modelId, batch);
    await embeddings.embed({ teamId: owner.teamId }, modelId, batch);

    const budget = await prisma.budget.findUniqueOrThrow({ where: { id: budgetId } });
    expect(budget.spendUsd.toNumber()).toBeCloseTo(0.83, 9);
    await drainEmailQueue();
    const sent = getMemoryTransport().sent();
    expect(sent.map((m) => m.to)).toEqual([owner.email]);
    expect(sent[0]!.subject).toContain('80%');
  });
});
