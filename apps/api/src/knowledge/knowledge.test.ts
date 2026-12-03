import request from 'supertest';
import { createApp } from '../../app';
import prisma from '../shared/db/client';
import { processKbIngest } from './ingest/ingest.processor';
import { addUserToTeam, authHeaders, authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../test-utils';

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
  return { ...authed, ...models };
}

describe('knowledge bases', () => {
  it('probes the embedding model on create and records its dimensions', async () => {
    const { agent, embedModelId, embedModel } = await arrange();

    const res = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Product docs', description: 'Pricing and refunds', embeddingModelId: embedModelId })
      .expect(201);

    expect(res.body).toMatchObject({
      name: 'Product docs',
      description: 'Pricing and refunds',
      embeddingModelId: embedModelId,
      embeddingModel: embedModel,
      dimensions: 32,
      chunkSize: 500,
      chunkOverlap: 50,
      documentCount: 0,
      chunkCount: 0,
    });
    expect(fake.embedRequests).toEqual([{ model: 'fake-embed', input: ['probe'] }]);

    const listed = await agent.get('/api/v1/knowledge-bases').expect(200);
    expect(listed.body.data.map((k: { id: string }) => k.id)).toEqual([res.body.id]);
    const got = await agent.get(`/api/v1/knowledge-bases/${res.body.id}`).expect(200);
    expect(got.body.name).toBe('Product docs');
  });

  it("answers a failed probe with 400 and the provider's own words", async () => {
    const { agent, embedModelId } = await arrange();
    fake.onEmbed(() => null);

    const res = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Docs', embeddingModelId: embedModelId })
      .expect(400);
    expect(res.body.error.code).toBe('EMBEDDING_PROBE_FAILED');
    expect(res.body.error.message).toMatch(/could not embed/i);
    expect(await prisma.knowledgeBase.count({ where: { name: 'Docs', embeddingModelId: embedModelId } })).toBe(0);
  });

  it('refuses a duplicate active name, bad chunk settings and a model from another team', async () => {
    const { agent, embedModelId } = await arrange();
    await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(201);
    const dup = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(409);
    expect(dup.body.error.code).toBe('KB_NAME_TAKEN');

    await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Bad', embeddingModelId: embedModelId, chunkSize: 100, chunkOverlap: 100 })
      .expect(400);

    const other = await arrange();
    await other.agent.post('/api/v1/knowledge-bases').send({ name: 'Theirs', embeddingModelId: embedModelId }).expect(404);
  });

  it('keeps a name unique when creates and renames to it race', async () => {
    const { agent, embedModelId, teamId } = await arrange();
    const creates = await Promise.all(
      Array.from({ length: 6 }, () => agent.post('/api/v1/knowledge-bases').send({ name: 'Handbook', embeddingModelId: embedModelId })),
    );
    expect(creates.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    expect(creates.filter((r) => r.status === 409).every((r) => r.body.error.code === 'KB_NAME_TAKEN')).toBe(true);

    const others = await Promise.all(
      ['A', 'B', 'C', 'D'].map((name) => agent.post('/api/v1/knowledge-bases').send({ name, kind: 'tables' }).expect(201)),
    );
    const renames = await Promise.all(others.map((o) => agent.patch(`/api/v1/knowledge-bases/${o.body.id}`).send({ name: 'Policies' })));
    expect(renames.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect(renames.filter((r) => r.status === 409).every((r) => r.body.error.code === 'KB_NAME_TAKEN')).toBe(true);
    expect(await prisma.knowledgeBase.count({ where: { teamId, name: { in: ['Handbook', 'Policies'] }, deletedAt: null } })).toBe(2);

    // A deleted base frees its name.
    const handbook = creates.find((r) => r.status === 201)!.body.id as string;
    await agent.delete(`/api/v1/knowledge-bases/${handbook}`).expect(204);
    await agent.post('/api/v1/knowledge-bases').send({ name: 'Handbook', kind: 'tables' }).expect(201);
  });

  it('lets a viewer read but not create, and hides another team’s base', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(201);

    const viewer = await addUserToTeam(app, teamId, 'viewer');
    await request(app).get(`/api/v1/knowledge-bases/${kb.body.id}`).set(authHeaders(viewer)).expect(200);
    await request(app)
      .post('/api/v1/knowledge-bases')
      .set(authHeaders(viewer))
      .send({ name: 'Nope', embeddingModelId: embedModelId })
      .expect(403);

    const other = await arrange();
    await other.agent.get(`/api/v1/knowledge-bases/${kb.body.id}`).expect(404);
  });

  it('updates the description and, while empty, re-probes a new model; delete hides it', async () => {
    const { agent, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(201);

    const patched = await agent
      .patch(`/api/v1/knowledge-bases/${kb.body.id}`)
      .send({ description: 'Refund policy', chunkSize: 300 })
      .expect(200);
    expect(patched.body).toMatchObject({ description: 'Refund policy', chunkSize: 300 });

    fake.onEmbed(() => [1, 2, 3, 4]);
    const remodelled = await agent
      .patch(`/api/v1/knowledge-bases/${kb.body.id}`)
      .send({ embeddingModelId: embedModelId })
      .expect(200);
    expect(remodelled.body.dimensions).toBe(4);

    await agent.delete(`/api/v1/knowledge-bases/${kb.body.id}`).expect(204);
    await agent.get(`/api/v1/knowledge-bases/${kb.body.id}`).expect(404);
    const listed = await agent.get('/api/v1/knowledge-bases').expect(200);
    expect(listed.body.data).toEqual([]);
    // The name is free again once the old base is deleted.
    await agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: embedModelId }).expect(201);
  });

  it('refuses to delete a model an active base embeds with, and allows it once the base is deleted', async () => {
    const { agent, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Uses the model', embeddingModelId: embedModelId }).expect(201);

    const blocked = await agent.delete(`/api/v1/gateway/models/${embedModelId}`).expect(409);
    expect(blocked.body.error.code).toBe('MODEL_IN_USE_BY_KNOWLEDGE_BASE');
    expect(blocked.body.error.message).toMatch(/Uses the model/);

    await agent.delete(`/api/v1/knowledge-bases/${kb.body.id}`).expect(204);
    await agent.delete(`/api/v1/gateway/models/${embedModelId}`).expect(204);
    await agent.get(`/api/v1/knowledge-bases/${kb.body.id}`).expect(404);
  });

  it('creates a base with each chunking method, defaulting to recursive', async () => {
    const { agent, embedModelId } = await arrange();
    const def = await agent.post('/api/v1/knowledge-bases').send({ name: 'Default', embeddingModelId: embedModelId }).expect(201);
    expect(def.body.chunkStrategy).toBe('recursive');
    for (const chunkStrategy of ['fixed', 'markdown', 'semantic', 'recursive']) {
      const res = await agent
        .post('/api/v1/knowledge-bases')
        .send({ name: `By ${chunkStrategy}`, embeddingModelId: embedModelId, chunkStrategy })
        .expect(201);
      expect(res.body.chunkStrategy).toBe(chunkStrategy);
      expect((await agent.get(`/api/v1/knowledge-bases/${res.body.id}`).expect(200)).body.chunkStrategy).toBe(chunkStrategy);
    }
    await agent.post('/api/v1/knowledge-bases').send({ name: 'Bad', embeddingModelId: embedModelId, chunkStrategy: 'magic' }).expect(400);
  });

  it('re-ingests every settled document when the chunking method changes, and chunks follow the new method', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Changing', embeddingModelId: embedModelId }).expect(201);
    const kbId = kb.body.id as string;
    const md = '# Billing\nPay monthly.\n\n# Support\nCall us.';
    const ids: string[] = [];
    for (const filename of ['a.md', 'b.md']) {
      const up = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename, text: md }).expect(201);
      ids.push(up.body.data[0].id);
      await processKbIngest({ teamId, documentId: up.body.data[0].id });
    }
    const chunksOf = async (id: string) =>
      (await prisma.knowledgeChunk.findMany({ where: { documentId: id }, orderBy: { position: 'asc' } })).map((c) => c.content);
    expect(await chunksOf(ids[0]!)).toEqual([md]);

    // An unrelated edit re-ingests nothing.
    const quiet = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ description: 'x' }).expect(200);
    expect(quiet.body.reingesting).toBe(0);

    const res = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkStrategy: 'markdown' }).expect(200);
    expect(res.body).toMatchObject({ chunkStrategy: 'markdown', reingesting: 2 });
    const statuses = await prisma.knowledgeDocument.findMany({ where: { id: { in: ids } }, select: { status: true } });
    expect(statuses.map((d) => d.status)).toEqual(['pending', 'pending']);
    // Still searchable on the old chunks until the swap.
    expect(await chunksOf(ids[0]!)).toEqual([md]);

    for (const id of ids) await processKbIngest({ teamId, documentId: id });
    expect(await chunksOf(ids[0]!)).toEqual(['Billing\nPay monthly.', 'Support\nCall us.']);

    // A document already pending is left alone (and not counted) on the next change.
    await prisma.knowledgeDocument.update({ where: { id: ids[0]! }, data: { status: 'pending' } });
    const again = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkSize: 200 }).expect(200);
    expect(again.body.reingesting).toBe(1);
    // Re-sending the same value changes nothing.
    const same = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkSize: 200, chunkStrategy: 'markdown' }).expect(200);
    expect(same.body.reingesting).toBe(0);
  });

  it('keeps a "By meaning" base at zero overlap, so a rename or an overlap edit re-embeds nothing', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    const kb = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Meaning', embeddingModelId: embedModelId, chunkStrategy: 'semantic', chunkOverlap: 80 })
      .expect(201);
    expect(kb.body.chunkOverlap).toBe(0);
    const kbId = kb.body.id as string;
    const up = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'a.txt', text: 'Cats purr.' }).expect(201);
    await processKbIngest({ teamId, documentId: up.body.data[0].id });

    // A base stored with an overlap before this rule (overlap means nothing to this method).
    await prisma.knowledgeBase.update({ where: { id: kbId }, data: { chunkOverlap: 50 } });
    const renamed = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ name: 'Meaning 2', chunkOverlap: 0 }).expect(200);
    expect(renamed.body).toMatchObject({ reingesting: 0, chunkOverlap: 0 });
    const overlap = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkOverlap: 120 }).expect(200);
    expect(overlap.body).toMatchObject({ reingesting: 0, chunkOverlap: 0 });
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: up.body.data[0].id } })).status).toBe('ready');

    // Leaving "By meaning" still re-embeds, and the new method takes the overlap it was sent.
    const fixed = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkStrategy: 'fixed', chunkOverlap: 40 }).expect(200);
    expect(fixed.body).toMatchObject({ reingesting: 1, chunkStrategy: 'fixed', chunkOverlap: 40 });
  });

  it('chunks by meaning through the base’s own embedding model', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    fake.onEmbed((t) => (/cat/i.test(t) ? [1, 0, 0, 0] : [0, 1, 0, 0]));
    const kb = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Semantic', embeddingModelId: embedModelId, chunkStrategy: 'semantic' })
      .expect(201);
    const text = 'Cats purr. A cat naps. Cats eat fish. Rockets fly. Rocket fuel burns. Rockets land.';
    const up = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 's.txt', text }).expect(201);
    await processKbIngest({ teamId, documentId: up.body.data[0].id });
    const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId: up.body.data[0].id }, orderBy: { position: 'asc' } });
    expect(chunks.map((c) => c.content)).toEqual(['Cats purr. A cat naps. Cats eat fish.', 'Rockets fly. Rocket fuel burns. Rockets land.']);
  });

  it('re-chunks with the new settings when they change while a document is being ingested', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Race', embeddingModelId: embedModelId, chunkStrategy: 'semantic' }).expect(201);
    const md = '# Billing\nPay monthly. Cancel any time.\n\n# Support\nCall us.';
    const up = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).send({ filename: 'r.md', text: md }).expect(201);
    const documentId = up.body.data[0].id as string;

    // The change lands mid-run, during the semantic chunker's sentence embedding. The fake awaits
    // the update before answering, so it has committed before the processor re-reads the settings.
    let changed = false;
    fake.onEmbed(async (t) => {
      if (!changed) {
        changed = true;
        await prisma.knowledgeBase.update({ where: { id: kb.body.id }, data: { chunkStrategy: 'markdown' } });
      }
      return Array.from({ length: 32 }, (_, i) => ((t.charCodeAt(i % t.length) + i) % 7) + 1);
    });
    await processKbIngest({ teamId, documentId });

    const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId }, orderBy: { position: 'asc' } });
    expect(chunks.map((c) => c.content)).toEqual(['Billing\nPay monthly. Cancel any time.', 'Support\nCall us.']);
  });
});
