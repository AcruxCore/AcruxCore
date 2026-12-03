import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../../knowledge/ingest/ingest.processor';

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

/** A base with one ingested document, embedded by the fake's 32-dimension model. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const up = await authed.agent
    .post(`/api/v1/knowledge-bases/${kb.body.id}/documents`)
    .send({ filename: 'cats.txt', text: 'Cats purr softly when they are content.' })
    .expect(201);
  await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  await authed.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/search`).send({ query: 'cats' }).expect(200);
  return { ...authed, ...models, kbId: kb.body.id as string };
}

describe('an embedding model a knowledge base uses', () => {
  it('cannot switch upstream model, but keeps every other edit', async () => {
    const { agent, embedModelId, kbId } = await arrange();

    const refused = await agent.patch(`/api/v1/gateway/models/${embedModelId}`).send({ upstreamModel: 'fake-embed-large' }).expect(409);
    expect(refused.body.error.code).toBe('MODEL_IN_USE_BY_KNOWLEDGE_BASE');
    expect(refused.body.error.message).toContain('"Zoo"');

    // A price change, or re-sending the same upstream model, is still fine.
    await agent.patch(`/api/v1/gateway/models/${embedModelId}`).send({ upstreamModel: 'fake-embed', inputPricePerM: 0.05 }).expect(200);
    await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'cats' }).expect(200);

    // Once the base is gone the model is free to change.
    await agent.delete(`/api/v1/knowledge-bases/${kbId}`).expect(204);
    await agent.patch(`/api/v1/gateway/models/${embedModelId}`).send({ upstreamModel: 'fake-embed-large' }).expect(200);
  });

  it('a provider that starts answering with another vector size gives a 409 that says so, not a 500', async () => {
    const { agent, kbId } = await arrange();
    fake.onEmbed(() => new Array(64).fill(0.5));

    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'cats' }).expect(409);

    expect(res.body.error.code).toBe('KB_DIMENSION_MISMATCH');
    expect(res.body.error.message).toContain('size 64');
    expect(res.body.error.message).toContain('size 32');
  });
});
