import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from './ingest.processor';

const app = createApp();
let fake: FakeProvider;
const DIMS = 1536;

beforeAll(async () => {
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

describe('ingesting a large document', () => {
  it('stores thousands of 1,536-dimension chunks in one swap and marks the document ready', async () => {
    // The size text-embedding-3-small returns. Set before the base exists: it probes the size.
    fake.onEmbed((t) => Array.from({ length: DIMS }, (_, i) => ((t.length * 31 + i * 7) % 997) / 997));
    const authed = await authedAgent(app);
    const models = await registerFakeModels(authed.agent, fake);
    const kb = await authed.agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Big', embeddingModelId: models.embedModelId, chunkSize: 100, chunkOverlap: 0 })
      .expect(201);
    // ~1.7 MB of words, uploaded as a file: thousands of chunks, the swap's slow case.
    const words = Array.from({ length: 400_000 }, (_, i) => `word${i % 5000}`).join(' ');
    const up = await authed.agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).attach('files', Buffer.from(words), 'big.txt').expect(201);
    const docId = up.body.data[0].id as string;

    await processKbIngest({ teamId: authed.teamId, documentId: docId });

    const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: docId } });
    expect(doc.status).toBe('ready');
    expect(doc.chunkCount).toBeGreaterThan(3000);
    expect(await prisma.knowledgeChunk.count({ where: { documentId: docId } })).toBe(doc.chunkCount);
  }, 240_000);
});
