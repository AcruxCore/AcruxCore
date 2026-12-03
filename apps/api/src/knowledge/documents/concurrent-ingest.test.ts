import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';
import { getKbIngestQueue } from '../ingest/ingest.queue';
import { KnowledgeRepository } from '../knowledge.repository';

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

/** A base with one ingested document. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'a.txt', text: 'a text' }).expect(201);
  const docId = up.body.data[0].id as string;
  await processKbIngest({ teamId: authed.teamId, documentId: docId });
  return { ...authed, kbId, docId };
}

/** Jobs waiting in the ingest queue for one document. */
async function queuedJobsFor(documentId: string): Promise<number> {
  const jobs = await getKbIngestQueue().getJobs(['waiting', 'delayed', 'active', 'prioritized']);
  return jobs.filter((j) => j?.data.documentId === documentId).length;
}

describe('one document changed by two requests at once', () => {
  it('leave only one chunk set, matching chunkCount', async () => {
    const { teamId, kbId, docId } = await arrange();
    const { dimensions } = await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId } });
    const rows = (tag: string) =>
      [0, 1, 2].map((position) => ({
        teamId,
        knowledgeBaseId: kbId,
        documentId: docId,
        position,
        content: `${tag} ${position}`,
        tokenCount: 2,
        embedding: Array.from({ length: dimensions! }, () => 0.1),
      }));
    const repo = new KnowledgeRepository();
    for (let trial = 0; trial < 5; trial++) {
      await Promise.all([
        repo.replaceChunks(docId, rows('first'), { chunkCount: 3, indexedHash: 'h1' }),
        repo.replaceChunks(docId, rows('second'), { chunkCount: 3, indexedHash: 'h2' }),
      ]);
      const stored = await prisma.knowledgeChunk.count({ where: { documentId: docId } });
      const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: docId } });
      expect({ trial, stored }).toEqual({ trial, stored: doc.chunkCount });
    }
  });

  it('a chunk delete while a swap holds the document waits for it instead of deadlocking', async () => {
    const { kbId, docId } = await arrange();
    const chunk = await prisma.knowledgeChunk.findFirstOrThrow({ where: { documentId: docId } });
    const repo = new KnowledgeRepository();
    let deleted: Promise<boolean | string> | undefined;
    // The swap's own statement order: lock the document, then delete its chunks. The chunk delete
    // starts after the lock is held, as when a chunk edit lands during an ingest.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM knowledge_documents WHERE id = ${docId}::uuid FOR UPDATE`;
        deleted = repo.deleteChunk(chunk.id, docId).catch((e: unknown) => String(e));
        await new Promise((r) => setTimeout(r, 300));
        await tx.$executeRaw`DELETE FROM knowledge_chunks WHERE document_id = ${docId}::uuid`;
      },
      { timeout: 15_000 },
    );
    // The swap removed every chunk first, so the delete finds nothing; nothing failed.
    expect(await deleted).toBe(false);
    expect(kbId).toBeTruthy();
  });

  it('chunk deletes and swaps of one document at once all finish, and chunkCount matches', async () => {
    const { teamId, kbId, docId } = await arrange();
    const { dimensions } = await prisma.knowledgeBase.findUniqueOrThrow({ where: { id: kbId } });
    const repo = new KnowledgeRepository();
    const rows = [0, 1, 2].map((position) => ({
      teamId,
      knowledgeBaseId: kbId,
      documentId: docId,
      position,
      content: `c ${position}`,
      tokenCount: 2,
      embedding: Array.from({ length: dimensions! }, () => 0.1),
    }));
    for (let trial = 0; trial < 10; trial++) {
      await repo.replaceChunks(docId, rows, { chunkCount: 3, indexedHash: 'h' });
      const ids = (await prisma.knowledgeChunk.findMany({ where: { documentId: docId }, select: { id: true } })).map((c) => c.id);
      await Promise.all([repo.deleteChunk(ids[0]!, docId), repo.replaceChunks(docId, rows, { chunkCount: 3, indexedHash: 'h' }), repo.deleteChunk(ids[1]!, docId)]);
      const stored = await prisma.knowledgeChunk.count({ where: { documentId: docId } });
      const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: docId } });
      expect({ trial, stored }).toEqual({ trial, stored: doc.chunkCount });
    }
  });

  it('a double-clicked reprocess queues one job and refuses the second click', async () => {
    const { agent, kbId, docId } = await arrange();
    for (let trial = 0; trial < 3; trial++) {
      await prisma.knowledgeDocument.update({ where: { id: docId }, data: { status: 'failed', error: 'boom' } });
      const before = await queuedJobsFor(docId);
      const url = `/api/v1/knowledge-bases/${kbId}/documents/${docId}/reprocess`;
      const [a, b] = await Promise.all([agent.post(url), agent.post(url)]);
      expect({ trial, statuses: [a.status, b.status].sort() }).toEqual({ trial, statuses: [200, 409] });
      expect((await queuedJobsFor(docId)) - before).toBe(1);
    }
  });
});
