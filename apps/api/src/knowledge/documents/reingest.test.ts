import { createHash } from 'crypto';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { markDocumentFailed, processKbIngest } from '../ingest/ingest.processor';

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

/** A base with one ingested document ("cats purr"). */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'a.txt', text: 'cats purr' }).expect(201);
  const documentId = up.body.data[0].id as string;
  return { ...authed, kbId, documentId };
}

/** Replaces the document text the way an edit will: new text, new hash, `pending`. */
async function editText(documentId: string, text: string) {
  await prisma.knowledgeDocument.update({
    where: { id: documentId },
    data: { text, contentHash: createHash('sha256').update(text).digest('hex'), status: 'pending' },
  });
}

describe('re-ingesting a document', () => {
  it('keeps the old chunks searchable until the new text is embedded', async () => {
    const { agent, teamId, kbId, documentId } = await arrange();
    await processKbIngest({ teamId, documentId });
    const doc = () => agent.get(`/api/v1/knowledge-bases/${kbId}/documents`).expect(200).then((r) => r.body.data[0]);
    expect(await doc()).toMatchObject({ status: 'ready', searchUsesPreviousVersion: false });

    await editText(documentId, 'rockets roar');
    const before = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'cats' }).expect(200);
    expect(before.body.data.map((h: { content: string }) => h.content)).toEqual(['cats purr']);
    expect(await doc()).toMatchObject({ status: 'pending', searchUsesPreviousVersion: true });

    await processKbIngest({ teamId, documentId });
    const rockets = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'rockets' }).expect(200);
    expect(rockets.body.data.map((h: { content: string }) => h.content)).toEqual(['rockets roar']);
    expect(await doc()).toMatchObject({ status: 'ready', chunkCount: 1, searchUsesPreviousVersion: false });
  });

  it('a failed re-embed keeps the previous chunks and says so', async () => {
    const { agent, teamId, kbId, documentId } = await arrange();
    await processKbIngest({ teamId, documentId });
    await editText(documentId, 'rockets roar');

    fake.onEmbed(() => null);
    await expect(processKbIngest({ teamId, documentId })).rejects.toThrow();
    await markDocumentFailed(teamId, documentId, 'embedding backend down');

    const failed = (await agent.get(`/api/v1/knowledge-bases/${kbId}/documents`).expect(200)).body.data[0];
    expect(failed).toMatchObject({ status: 'failed', chunkCount: 1, searchUsesPreviousVersion: true });
    fake.reset(); // the search query itself needs the embedding provider back
    const hits = await agent.post(`/api/v1/knowledge-bases/${kbId}/search`).send({ query: 'cats' }).expect(200);
    expect(hits.body.data.map((h: { content: string }) => h.content)).toEqual(['cats purr']);
  });

  it('a first ingestion that fails leaves no chunks', async () => {
    const { agent, teamId, kbId, documentId } = await arrange();

    fake.onEmbed(() => null);
    await expect(processKbIngest({ teamId, documentId })).rejects.toThrow();
    await markDocumentFailed(teamId, documentId, 'embedding backend down');

    const failed = (await agent.get(`/api/v1/knowledge-bases/${kbId}/documents`).expect(200)).body.data[0];
    expect(failed).toMatchObject({ status: 'failed', chunkCount: 0, searchUsesPreviousVersion: false });
    const n = await prisma.knowledgeChunk.count({ where: { documentId } });
    expect(n).toBe(0);
  });
});
