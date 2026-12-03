import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

describe('multipart upload limits on text fields', () => {
  it('refuses an upload padded with large text fields, and still takes a plain one', async () => {
    const authed = await authedAgent(app);
    const models = await registerFakeModels(authed.agent, fake);
    const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
    const url = `/api/v1/knowledge-bases/${kb.body.id}/documents`;

    // One 1 MB field: busboy's default would have buffered it into req.body.
    const oversize = await authed.agent.post(url).field('junk', 'x'.repeat(1024 * 1024 - 1)).attach('files', Buffer.from('hello'), 'a.txt');
    expect(oversize.status).toBe(400);
    expect(oversize.body.error.message).toContain('Upload rejected');

    // Many small fields: each under the size cap, together over the count cap.
    let many = authed.agent.post(url);
    for (let i = 0; i < 40; i++) many = many.field(`f${i}`, 'x');
    const tooMany = await many.attach('files', Buffer.from('hello'), 'b.txt');
    expect(tooMany.status).toBe(400);

    const ok = await authed.agent.post(url).attach('files', Buffer.from('hello world'), 'c.txt').expect(201);
    expect(ok.body.data.map((d: { filename: string }) => d.filename)).toEqual(['c.txt']);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kb.body.id } })).toBe(1);
  });
});
