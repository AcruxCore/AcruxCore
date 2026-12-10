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

/** A signed-in team with one documents base. */
async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
  const kbId = kb.body.id as string;
  return { ...authed, kbId, url: `/api/v1/knowledge-bases/${kbId}/documents` };
}

describe('NUL characters in document text', () => {
  it('stores an uploaded .txt holding NUL bytes without them, and keeps the rest of the batch', async () => {
    const { agent, teamId, kbId, url } = await arrange();
    const res = await agent
      .post(url)
      .attach('files', Buffer.from('Refunds take\u0000 five days.\u0000'), 'refunds.txt')
      .attach('files', Buffer.from('Shipping is free.'), 'shipping.txt');
    expect(res.status).toBe(201);
    expect(res.body.data.map((d: { filename: string }) => d.filename)).toEqual(['refunds.txt', 'shipping.txt']);
    const doc = await prisma.knowledgeDocument.findFirstOrThrow({ where: { knowledgeBaseId: kbId, filename: 'refunds.txt' } });
    expect(doc.text).toBe('Refunds take five days.');
    await processKbIngest({ teamId, documentId: doc.id });
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe('ready');
  });

  it('strips NUL from pasted, pushed and edited text', async () => {
    const { agent, url } = await arrange();
    const pasted = await agent.post(url).send({ filename: 'a.txt', text: 'one\u0000 two' });
    expect(pasted.status).toBe(201);
    const id = pasted.body.data[0].id as string;
    expect((await agent.get(`${url}/${id}`).expect(200)).body.text).toBe('one two');

    const pushed = await agent.post(url).send({ sourceUrl: 'https://example.com/help', text: '# Help\u0000\n\nAsk us.' });
    expect(pushed.status).toBe(201);
    expect((await agent.get(`${url}/${pushed.body.data[0].id}`).expect(200)).body.text).toBe('# Help\n\nAsk us.');

    await prisma.knowledgeDocument.update({ where: { id }, data: { status: 'ready' } });
    const edited = await agent.patch(`${url}/${id}`).send({ text: 'three\u0000 four' });
    expect(edited.status).toBe(200);
    expect((await agent.get(`${url}/${id}`).expect(200)).body.text).toBe('three four');
  });

  it('stores a CSV holding NUL bytes in a tables base without them', async () => {
    const { agent } = await authedAgent(app);
    const kb = await agent.post('/api/v1/knowledge-bases').send({ name: 'Tables', kind: 'tables' }).expect(201);
    const res = await agent.post(`/api/v1/knowledge-bases/${kb.body.id}/documents`).attach('files', Buffer.from('sku,name\n1,mu\u0000g\n'), 'items.csv');
    expect(res.status).toBe(201);
    const doc = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: res.body.data[0].id } });
    expect(doc.text).toBe('sku,name\n1,mug\n');

    const added = await agent
      .post(`/api/v1/knowledge-bases/${kb.body.id}/documents/${doc.id}/rows`)
      .send({ expectedHash: doc.contentHash, values: { sku: 2, name: 'cu\u0000p' } });
    expect(added.status).toBe(201);
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } })).text).toBe('sku,name\n1,mug\n2,cup\n');
  });

  it('still refuses with a 400 what these routes do not strip', async () => {
    // Only document text and row values are stripped. A NUL anywhere else (a name,
    // a filename) or half an emoji anywhere reached Postgres and came back as a 500.
    const { agent, kbId, url } = await arrange();
    const cases: Array<[string, () => Promise<import('supertest').Response>]> = [
      ['rename the base', () => agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ name: 'a\u0000b' })],
      ['filename of pasted text', () => agent.post(url).send({ filename: 'a\u0000.txt', text: 'fine' })],
      ['half an emoji in pasted text', () => agent.post(url).send({ filename: 'a.txt', text: 'half \ud83d' })],
    ];
    for (const [label, call] of cases) {
      const res = await call();
      expect({ label, status: res.status, code: res.body?.error?.code }).toEqual({ label, status: 400, code: 'VALIDATION_ERROR' });
    }
  });

  it('treats text that is only NUL and whitespace as empty', async () => {
    const { agent, url } = await arrange();
    const res = await agent.post(url).send({ filename: 'a.txt', text: '\u0000 \u0000' }).expect(400);
    expect(res.body.error.code).toBe('NO_TEXT_EXTRACTED');
  });
});

describe('size of pasted and edited text', () => {
  // The schemas allow 10 MB of text, but the app-wide JSON parser stopped at 1 MB with a 413.
  const twoMb = `${'Refunds take five days. '.repeat(90_000)}`;

  it('takes pasted, pushed and edited text over 1 MB', async () => {
    const { agent, url } = await arrange();
    const pasted = await agent.post(url).send({ filename: 'big.txt', text: twoMb });
    expect(pasted.status).toBe(201);
    const id = pasted.body.data[0].id as string;
    expect(pasted.body.data[0].sizeBytes).toBe(Buffer.byteLength(twoMb));

    const pushed = await agent.post(url).send({ sourceUrl: 'https://example.com/big', text: twoMb });
    expect(pushed.status).toBe(201);

    await prisma.knowledgeDocument.update({ where: { id }, data: { status: 'ready' } });
    const edited = await agent.patch(`${url}/${id}`).send({ text: `${twoMb}Edited.` });
    expect(edited.status).toBe(200);
    expect(edited.body.status).toBe('pending');

    // The larger ceiling is only on those two routes.
    const other = await agent.patch(`${url}/${id}/chunks/${id}`).send({ content: twoMb });
    expect(other.status).toBe(413);
  });

  it('measures the 10 MB limit in bytes, with a 400 naming it', async () => {
    const { agent, url } = await arrange();
    // 5.5 million characters, 11 MB as UTF-8: under the limit in characters, over it in bytes.
    const res = await agent.post(url).send({ filename: 'accents.txt', text: 'é'.repeat(5_500_000) });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('10 MB');
  });
});

describe('uploaded file names', () => {
  it('keeps an accented or CJK file name as sent', async () => {
    const { agent, url } = await arrange();
    const res = await agent.post(url).attach('files', Buffer.from('Hello.'), 'résumé-文档.txt');
    expect(res.status).toBe(201);
    expect(res.body.data[0].filename).toBe('résumé-文档.txt');
  });
});
