import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';
import { __failIngestEnqueueAfterForTest, __hangIngestEnqueueForTest, getKbIngestQueue } from '../ingest/ingest.queue';

const app = createApp();
let fake: FakeProvider;

const QUEUE_ERROR = 'Could not queue this document for processing. Reprocess it to try again.';

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterEach(() => {
  __failIngestEnqueueAfterForTest(null);
  __hangIngestEnqueueForTest(false);
});
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

/** A base with three ingested documents. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Zoo', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  const ids: string[] = [];
  for (const name of ['a', 'b', 'c']) {
    const up = await authed.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: `${name}.txt`, text: `${name} text` }).expect(201);
    ids.push(up.body.data[0].id as string);
    await processKbIngest({ teamId: authed.teamId, documentId: ids[ids.length - 1] });
  }
  return { ...authed, kbId, ids };
}

/** Jobs in the ingest queue for one document. */
async function queuedJobsFor(documentId: string): Promise<number> {
  const jobs = await getKbIngestQueue().getJobs(['waiting', 'delayed', 'active', 'prioritized']);
  return jobs.filter((j) => j?.data.documentId === documentId).length;
}

const statuses = async (kbId: string) =>
  (await prisma.knowledgeDocument.findMany({ where: { knowledgeBaseId: kbId }, orderBy: { filename: 'asc' }, select: { status: true, error: true } }));

describe('an ingest job that cannot be queued', () => {
  it('fails the documents that were not queued after a chunk-settings change, and reprocess recovers one', async () => {
    const { agent, kbId, ids } = await arrange();
    __failIngestEnqueueAfterForTest(1);
    const res = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkSize: 200 }).expect(200);
    expect(res.body.chunkSize).toBe(200);
    const rows = await statuses(kbId);
    expect(rows.filter((r) => r.status === 'failed')).toHaveLength(2);
    expect(rows.filter((r) => r.status === 'pending')).toHaveLength(1);
    expect(rows.filter((r) => r.status === 'failed').every((r) => r.error === QUEUE_ERROR)).toBe(true);

    __failIngestEnqueueAfterForTest(null);
    const failed = await prisma.knowledgeDocument.findFirstOrThrow({ where: { id: { in: ids }, status: 'failed' } });
    const queuedBefore = await queuedJobsFor(failed.id);
    const re = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${failed.id}/reprocess`).expect(200);
    expect(re.body.status).toBe('pending');
    expect((await queuedJobsFor(failed.id)) - queuedBefore).toBe(1);
  });

  it('fails an uploaded document and still lists it', async () => {
    const { agent, kbId } = await arrange();
    __failIngestEnqueueAfterForTest(0);
    const up = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'd.txt', text: 'd text' }).expect(201);
    expect(up.body.data[0]).toMatchObject({ filename: 'd.txt', status: 'failed', error: QUEUE_ERROR });
  });

  it('fails an edited document and a reprocessed one', async () => {
    const { agent, kbId, ids } = await arrange();
    __failIngestEnqueueAfterForTest(0);
    const edit = await agent.patch(`/api/v1/knowledge-bases/${kbId}/documents/${ids[0]}`).send({ text: 'new text' }).expect(200);
    expect(edit.body).toMatchObject({ status: 'failed', error: QUEUE_ERROR });
    const re = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${ids[0]}/reprocess`).expect(200);
    expect(re.body).toMatchObject({ status: 'failed', error: QUEUE_ERROR });
  });
});

describe('a queue that never answers (Redis unreachable)', () => {
  it('still answers the upload within the enqueue timeout and fails the document', async () => {
    const { agent, kbId } = await arrange();
    __hangIngestEnqueueForTest(true);
    const startedAt = Date.now();
    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .send({ filename: 'd.txt', text: 'd text' })
      .timeout(9_000)
      .expect(201);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(up.body.data[0]).toMatchObject({ filename: 'd.txt', status: 'failed', error: QUEUE_ERROR });
    const row = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: up.body.data[0].id } });
    expect(row).toMatchObject({ status: 'failed', error: QUEUE_ERROR });
  }, 15_000);

  it('fails every document of a chunk-settings change after one timeout, not one timeout each', async () => {
    const { agent, teamId, kbId } = await arrange();
    const up = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'd.txt', text: 'd text' }).expect(201);
    await processKbIngest({ teamId, documentId: up.body.data[0].id });
    __hangIngestEnqueueForTest(true);
    const startedAt = Date.now();
    const res = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ chunkSize: 200 }).timeout(25_000).expect(200);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(res.body.reingesting).toBe(0);
    const rows = await statuses(kbId);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.status === 'failed' && r.error === QUEUE_ERROR)).toBe(true);
  }, 30_000);

  it('fails every file of an upload after one timeout', async () => {
    const { agent, kbId } = await arrange();
    __hangIngestEnqueueForTest(true);
    const startedAt = Date.now();
    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from('one'), { filename: 'x1.txt', contentType: 'text/plain' })
      .attach('files', Buffer.from('two'), { filename: 'x2.txt', contentType: 'text/plain' })
      .attach('files', Buffer.from('three'), { filename: 'x3.txt', contentType: 'text/plain' })
      .timeout(25_000)
      .expect(201);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(up.body.data).toHaveLength(3);
    for (const d of up.body.data) expect(d).toMatchObject({ status: 'failed', error: QUEUE_ERROR });
    const stored = await prisma.knowledgeDocument.findMany({ where: { id: { in: up.body.data.map((d: { id: string }) => d.id) } } });
    expect(stored.every((r) => r.status === 'failed' && r.error === QUEUE_ERROR)).toBe(true);
  }, 30_000);
});

describe('reprocessing a document that is still in progress', () => {
  it('accepts one that has not moved for 16 minutes and refuses one at 1 minute', async () => {
    const { agent, kbId, ids } = await arrange();
    for (const status of ['pending', 'processing'] as const) {
      await prisma.knowledgeDocument.update({ where: { id: ids[0] }, data: { status } });
      await prisma.$executeRaw`UPDATE knowledge_documents SET updated_at = now() - interval '1 minute' WHERE id = ${ids[0]}::uuid`;
      const young = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${ids[0]}/reprocess`).expect(409);
      expect(young.body.code ?? young.body.error?.code).toBe('DOCUMENT_NOT_FAILED');
      expect(JSON.stringify(young.body)).toMatch(/still in progress.*in about \d+ minutes?/);

      await prisma.$executeRaw`UPDATE knowledge_documents SET updated_at = now() - interval '16 minutes' WHERE id = ${ids[0]}::uuid`;
      const queuedBefore = await queuedJobsFor(ids[0]);
      const old = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${ids[0]}/reprocess`).expect(200);
      expect(old.body.status).toBe('pending');
      expect((await queuedJobsFor(ids[0])) - queuedBefore).toBe(1);
    }
  });

  it('moves updatedAt on every status change', async () => {
    const { kbId, ids } = await arrange();
    await prisma.$executeRaw`UPDATE knowledge_documents SET updated_at = now() - interval '1 hour' WHERE id = ${ids[0]}::uuid`;
    const { KnowledgeRepository } = await import('../knowledge.repository');
    await new KnowledgeRepository().setDocumentStatus(ids[0], 'processing');
    const row = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(Date.now() - row.updatedAt.getTime()).toBeLessThan(60_000);
    expect(kbId).toBeTruthy();
  });
});
