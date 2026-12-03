import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';
import { processKbIngest } from './ingest/ingest.processor';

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

/** A base with two one-chunk documents, both ingested. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  for (const [filename, text] of [
    ['cats.txt', 'Cats purr softly when they are content.'],
    ['rockets.txt', 'Rockets launch from the pad with a roar.'],
  ]) {
    const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename, text }).expect(201);
    await processKbIngest({ teamId: authed.teamId, documentId: up.body.data[0].id });
  }
  return { ...authed, ...models, kbId };
}

describe('POST /knowledge-bases/:id/search', () => {
  it('returns the closest chunks first with a cosine score', async () => {
    const { agent, kbId } = await arrange();

    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'a cat purring', topK: 2 }).expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]).toMatchObject({ filename: 'cats.txt', content: 'Cats purr softly when they are content.' });
    expect(res.body.data[0].score).toBeGreaterThan(res.body.data[1].score);
    expect(res.body.data[0].score).toBeLessThanOrEqual(1);
    expect(res.body.data[0].score).toBeGreaterThan(0);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['chunkId', 'content', 'documentId', 'filename', 'score', 'sourceUrl']);
    expect(res.body.data[0].sourceUrl).toBeNull(); // an uploaded file has no page URL
  });

  it('defaults topK to 5, validates it, and finds nothing in documents still pending', async () => {
    const { agent, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Empty', embeddingModelId: embedModelId }).expect(201);
    await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'a.txt', text: 'not ingested yet' }).expect(201);

    const res = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/search`).send({ query: 'ingested' }).expect(200);
    expect(res.body.data).toEqual([]);

    await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/search`).send({ query: 'x', topK: 21 }).expect(400);
    await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/search`).send({ query: '' }).expect(400);
  });

  it("applies a virtual key's model allow-list to the embedding model", async () => {
    const { agent, kbId, embedModel } = await arrange();
    const allowed = await agent.post('/api/v1/gateway/keys').send({ name: 'ok', allowedModels: [embedModel] }).expect(201);
    const denied = await agent.post('/api/v1/gateway/keys').send({ name: 'no', allowedModels: ['something-else'] }).expect(201);

    await request(app)
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .set('Authorization', `Bearer ${allowed.body.key}`)
      .send({ query: 'rocket' })
      .expect(200);
    const res = await request(app)
      .post(`/api/v1/knowledge-bases/${kbId}/search`)
      .set('Authorization', `Bearer ${denied.body.key}`)
      .send({ query: 'rocket' })
      .expect(403);
    expect(res.body.error.code).toBe('MODEL_NOT_ALLOWED');
  });
});
