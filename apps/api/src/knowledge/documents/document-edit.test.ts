import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';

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

const CATS = Array(25).fill('cats purr softly').join(' ');
const DOGS = Array(25).fill('dogs bark loudly').join(' ');

type Hit = { content: string; documentId: string };

/** A base with one ingested document of two paragraphs (each paragraph fills a chunk). */
async function arrange(text = `${CATS}\n\n${DOGS}`) {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ name: 'Zoo', embeddingModelId: models.embedModelId, chunkSize: 100, chunkOverlap: 0 })
    .expect(201);
  const kbId = kb.body.id as string;
  const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'a.txt', text }).expect(201);
  const documentId = up.body.data[0].id as string;
  await processKbIngest({ teamId: authed.teamId, documentId });
  const base = `/api/v1/knowledge-bases/${kbId}/documents/${documentId}`;
  const search = async (query: string) =>
    ((await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query }).expect(200)).body.data as Hit[]);
  return { ...authed, kbId, documentId, base, search };
}

describe('viewing and editing documents and chunks', () => {
  it("shows a document's text and its chunks", async () => {
    const { agent, base } = await arrange();
    const doc = await agent.get(base).expect(200);
    expect(doc.body).toMatchObject({ filename: 'a.txt', status: 'ready', text: `${CATS}\n\n${DOGS}` });
    const list = await agent.get(`/api/v1/knowledge-bases/${doc.body.knowledgeBaseId}/documents`).expect(200);
    expect(list.body.data[0].text).toBeUndefined();

    const chunks = await agent.get(`${base}/chunks`).expect(200);
    expect(chunks.body.data.map((c: { content: string }) => c.content)).toEqual([CATS, DOGS]);
    expect(chunks.body.data[0]).toMatchObject({ position: 0, edited: false });
    expect(chunks.body.data[0].tokenCount).toBeGreaterThan(0);
    expect(typeof chunks.body.data[0].id).toBe('string');
  });

  it('editing the text re-embeds and search follows the edit', async () => {
    const { agent, teamId, documentId, base, search } = await arrange();
    const res = await agent.patch(base).send({ text: 'rockets roar upward' }).expect(200);
    expect(res.body).toMatchObject({ status: 'pending', searchUsesPreviousVersion: true });
    expect(res.body.text).toBeUndefined();

    await processKbIngest({ teamId, documentId });
    expect((await search('rockets')).map((h) => h.content)).toEqual(['rockets roar upward']);
    const old = (await search('cats purr')).filter((h) => h.content.includes('cats'));
    expect(old).toEqual([]);

    // Same text again: no re-ingest, document stays ready.
    const same = await agent.patch(base).send({ text: 'rockets roar upward' }).expect(200);
    expect(same.body.status).toBe('ready');
    const renamed = await agent.patch(base).send({ filename: 'b.txt' }).expect(200);
    expect(renamed.body).toMatchObject({ filename: 'b.txt', status: 'ready' });

    await agent.patch(base).send({}).expect(400);
    const blank = await agent.patch(base).send({ text: '  \n ' }).expect(400);
    expect(blank.body.error.code).toBe('NO_TEXT_EXTRACTED');
  });

  it('refuses an edit while the document is busy', async () => {
    const { agent, documentId, base } = await arrange();
    await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: 'pending' } });
    const res = await agent.patch(base).send({ text: 'new words here' }).expect(409);
    expect(res.body.error.code).toBe('DOCUMENT_BUSY');
    await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status: 'processing' } });
    await agent.patch(base).send({ text: 'new words here' }).expect(409);
    const row = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: documentId } });
    expect(row.text).toBe(`${CATS}\n\n${DOGS}`);
  });

  it('counts the tokens of a chunk that is one long unbroken run without stalling the API', async () => {
    const { agent, base } = await arrange();
    const chunks = (await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string }>;
    // 20,000 characters is the most a chunk may hold. Plain BPE on one run this long blocked the
    // event loop for 23 s, stalling every other request on the process.
    const started = Date.now();
    const res = await agent.patch(`${base}/chunks/${chunks[0]!.id}`).send({ content: 'a'.repeat(20_000) }).expect(200);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.body.tokenCount).toBeGreaterThan(0);
  });

  it('editing a chunk re-embeds only that chunk', async () => {
    const { agent, base, search } = await arrange();
    const chunks = (await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string; content: string }>;
    const target = chunks[0]!;
    fake.reset();
    const res = await agent.patch(`${base}/chunks/${target.id}`).send({ content: 'zebras gallop fast' }).expect(200);
    expect(res.body).toMatchObject({ id: target.id, content: 'zebras gallop fast', edited: true, position: 0 });
    expect(res.body.tokenCount).toBeGreaterThan(0);
    expect(fake.embedRequests).toHaveLength(1);
    expect(fake.embedRequests[0]!.input).toEqual(['zebras gallop fast']);

    const hits = await search('zebras gallop');
    expect(hits[0]!.content).toBe('zebras gallop fast');
    const after = (await agent.get(`${base}/chunks`).expect(200)).body.data;
    expect(after[1]).toMatchObject({ content: DOGS, edited: false });
  });

  it('a chunk-setting change re-chunks the document from its text, replacing chunks edited by hand', async () => {
    const { agent, teamId, kbId, documentId, base, search } = await arrange();
    const [target] = (await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string }>;
    await agent.patch(`${base}/chunks/${target!.id}`).send({ content: 'zebras gallop fast' }).expect(200);

    const changed = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkSize: 200 }).expect(200);
    expect(changed.body.reingesting).toBe(1);
    await processKbIngest({ teamId, documentId });

    // What the base dialog warns about: the hand edit is gone, chunks come from the text again.
    const after = (await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ content: string; edited: boolean }>;
    expect(after.some((c) => c.content.includes('zebras'))).toBe(false);
    expect(after.every((c) => !c.edited)).toBe(true);
    expect(after.map((c) => c.content).join(' ')).toContain('cats purr softly');
    expect((await search('zebras gallop')).some((h) => h.content.includes('zebras'))).toBe(false);
  });

  it('a failed chunk re-embed changes nothing', async () => {
    const { agent, base } = await arrange();
    const chunk = ((await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string }>)[0]!;
    fake.onEmbed(() => null);
    const res = await agent.patch(`${base}/chunks/${chunk.id}`).send({ content: 'zebras gallop fast' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PROVIDER_ERROR');
    const row = await prisma.knowledgeChunk.findUniqueOrThrow({ where: { id: chunk.id } });
    expect(row).toMatchObject({ content: CATS, edited: false });
  });

  it('deleting a chunk removes it from search and the count', async () => {
    const { agent, kbId, base, search } = await arrange();
    const chunk = ((await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string }>)[0]!;
    await agent.delete(`${base}/chunks/${chunk.id}`).expect(204);
    const doc = await agent.get(base).expect(200);
    expect(doc.body.chunkCount).toBe(1);
    expect((await search('cats purr')).map((h) => h.content)).toEqual([DOGS]);
    await agent.delete(`${base}/chunks/${chunk.id}`).expect(404);
    expect((await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200)).body.chunkCount).toBe(1);
  });

  it('refuses chunk edits and deletes while the document is busy', async () => {
    const { agent, documentId, base } = await arrange();
    const chunk = ((await agent.get(`${base}/chunks`).expect(200)).body.data as Array<{ id: string }>)[0]!;
    for (const status of ['pending', 'processing'] as const) {
      await prisma.knowledgeDocument.update({ where: { id: documentId }, data: { status } });
      const edit = await agent.patch(`${base}/chunks/${chunk.id}`).send({ content: 'zebras gallop fast' }).expect(409);
      expect(edit.body.error.code).toBe('DOCUMENT_BUSY');
      const del = await agent.delete(`${base}/chunks/${chunk.id}`).expect(409);
      expect(del.body.error.code).toBe('DOCUMENT_BUSY');
    }
    const row = await prisma.knowledgeChunk.findUniqueOrThrow({ where: { id: chunk.id } });
    expect(row).toMatchObject({ content: CATS, edited: false });
  });

  it("answers 404 for a real chunk id from another document or another team's document", async () => {
    const mine = await arrange();
    const sibling = await mine.agent
      .post(`/api/v1/knowledge-bases/${mine.kbId}/documents`)
      .send({ filename: 'b.txt', text: 'owls hoot at night' })
      .expect(201);
    const siblingId = sibling.body.data[0].id as string;
    await processKbIngest({ teamId: mine.teamId, documentId: siblingId });
    const siblingBase = `/api/v1/knowledge-bases/${mine.kbId}/documents/${siblingId}`;
    const siblingChunk = ((await mine.agent.get(`${siblingBase}/chunks`).expect(200)).body.data as Array<{ id: string }>)[0]!;

    // Same team, same base, wrong document.
    await mine.agent.patch(`${mine.base}/chunks/${siblingChunk.id}`).send({ content: 'x' }).expect(404);
    await mine.agent.delete(`${mine.base}/chunks/${siblingChunk.id}`).expect(404);

    // Another team, naming its own base and document but my chunk.
    const theirs = await arrange();
    await theirs.agent.patch(`${theirs.base}/chunks/${siblingChunk.id}`).send({ content: 'x' }).expect(404);
    await theirs.agent.delete(`${theirs.base}/chunks/${siblingChunk.id}`).expect(404);
    // And my document path, which is not theirs at all.
    await theirs.agent.delete(`${siblingBase}/chunks/${siblingChunk.id}`).expect(404);

    const still = await prisma.knowledgeChunk.findUniqueOrThrow({ where: { id: siblingChunk.id } });
    expect(still).toMatchObject({ content: 'owls hoot at night', edited: false });
  });

  it('another team gets 404 on every new route', async () => {
    const { base } = await arrange();
    const other = await authedAgent(app);
    const chunkId = '00000000-0000-4000-8000-000000000001';
    await other.agent.get(base).expect(404);
    await other.agent.patch(base).send({ filename: 'x.txt' }).expect(404);
    await other.agent.get(`${base}/chunks`).expect(404);
    await other.agent.patch(`${base}/chunks/${chunkId}`).send({ content: 'x' }).expect(404);
    await other.agent.delete(`${base}/chunks/${chunkId}`).expect(404);
  });
});
