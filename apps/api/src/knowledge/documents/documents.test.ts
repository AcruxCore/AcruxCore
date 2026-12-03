import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { readFileSync } from 'fs';
import { join } from 'path';
import JSZip from 'jszip';
import { processKbIngest, markDocumentFailed } from '../ingest/ingest.processor';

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

/**
 * A one-page PDF whose only text is `text`, with a correct cross-reference table, built
 * here so the test needs no binary fixture.
 */
function minimalPdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A Word document built here: each entry is a paragraph with a Word style id (`Title`, `Heading1`, ...) or none. */
async function docxWith(paras: Array<{ style?: string; text: string }>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
  );
  const styles = [['Title', 'Title'], ['Heading1', 'heading 1'], ['Heading2', 'heading 2']]
    .map(([id, name]) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`)
    .join('');
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`);
  const body = paras
    .map((p) => `<w:p>${p.style ? `<w:pPr><w:pStyle w:val="${p.style}"/></w:pPr>` : ''}<w:r><w:t>${p.text}</w:t></w:r></w:p>`)
    .join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** One long sentence (about 90 tokens), so a heading plus its section cannot share a 100-token chunk. */
const filler = (lead: string): string => `${lead} ${Array.from({ length: 12 }, (_, i) => `rule number ${i + 1} applies to every employee`).join(', ')}.`;
const HANDBOOK = [
  { style: 'Title', text: 'Employee Handbook' },
  { style: 'Heading1', text: 'Leave' },
  { text: filler('Staff get 25 days of paid leave each year:') },
  { style: 'Heading2', text: 'Carry-over' },
  { text: filler('Unused days carry over until March:') },
  { style: 'Heading1', text: 'Expenses' },
  { text: filler('Claim expenses within 30 days with a receipt:') },
];
const HANDBOOK_HEADINGS = ['Employee Handbook', 'Leave', 'Carry-over', 'Expenses'];

async function arrange() {
  const authed = await authedAgent(app);
  const models = await registerFakeModels(authed.agent, fake);
  const kb = await authed.agent
    .post('/api/v1/knowledge-bases')
    .send({ name: 'Policies', embeddingModelId: models.embedModelId, chunkSize: 100, chunkOverlap: 10 })
    .expect(201);
  return { ...authed, ...models, kbId: kb.body.id as string };
}

const REFUNDS = Array.from({ length: 30 }, (_, i) => `Refund rule ${i}: items are refundable within 30 days of delivery.`).join('\n\n');

describe('knowledge documents', () => {
  it('uploads a file, ingests it into chunks once however often the job runs, and lists it ready', async () => {
    const { agent, teamId, kbId } = await arrange();

    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from(REFUNDS, 'utf8'), { filename: 'refunds.md', contentType: 'text/markdown' })
      .expect(201);
    expect(up.body.data).toHaveLength(1);
    const doc = up.body.data[0];
    expect(doc).toMatchObject({ filename: 'refunds.md', status: 'pending', chunkCount: 0, sizeBytes: Buffer.byteLength(REFUNDS) });
    expect(doc.text).toBeUndefined();

    await processKbIngest({ teamId, documentId: doc.id });
    const listed = await agent.get(`/api/v1/knowledge-bases/${kbId}/documents`).expect(200);
    const ready = listed.body.data[0];
    expect(ready.status).toBe('ready');
    expect(ready.chunkCount).toBeGreaterThan(3);

    // A retried job deletes its earlier chunks first, so nothing is duplicated.
    await processKbIngest({ teamId, documentId: doc.id });
    const chunks = await prisma.$queryRaw<Array<{ n: number; dims: number }>>`
      SELECT count(*)::int AS n, max(vector_dims(embedding))::int AS dims FROM knowledge_chunks WHERE document_id = ${doc.id}::uuid`;
    expect(chunks[0]).toEqual({ n: ready.chunkCount, dims: 32 });

    const kb = await agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200);
    expect(kb.body).toMatchObject({ documentCount: 1, chunkCount: ready.chunkCount });
  });

  it('accepts pasted text and extracts the text of a PDF', async () => {
    const { agent, teamId, kbId } = await arrange();
    const pasted = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .send({ filename: 'note.txt', text: 'Shipping takes five days.' })
      .expect(201);
    expect(pasted.body.data[0]).toMatchObject({ filename: 'note.txt', mimeType: 'text/plain', status: 'pending' });

    const pdf = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', minimalPdf('Hello PDF world'), { filename: 'hello.pdf', contentType: 'application/pdf' })
      .expect(201);
    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: pdf.body.data[0].id } });
    expect(stored.text).toContain('Hello PDF world');
    await processKbIngest({ teamId, documentId: stored.id });
    expect((await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: stored.id } })).status).toBe('ready');
  });

  it('extracts and ingests a Word document, and refuses a corrupt one', async () => {
    const { agent, teamId, kbId } = await arrange();
    const docx = readFileSync(join(__dirname, '../ingest/__fixtures__/quarterly-notes.docx'));
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', docx, { filename: 'quarterly-notes.docx', contentType: type })
      .expect(201);
    expect(up.body.data[0]).toMatchObject({ filename: 'quarterly-notes.docx', mimeType: type });
    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: up.body.data[0].id } });
    expect(stored.text).toContain('Penguins nest on the southern ice shelf.');
    expect(stored.text).toContain('Atlantis plan is 42 dollars');
    await processKbIngest({ teamId, documentId: stored.id });
    const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId: stored.id } });
    expect(chunks.map((c) => c.content).join(' ')).toContain('Atlantis');

    const bad = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from('not a zip'), { filename: 'broken.docx', contentType: type })
      .expect(400);
    expect(bad.body.error.message).toMatch(/Word document/);
  });

  it('keeps .docx headings, so "By meaning" leaves no heading-only chunk and "Markdown headings" splits per section', async () => {
    const { agent, teamId, embedModelId } = await arrange();
    const docx = await docxWith(HANDBOOK);
    const upload = async (id: string) => {
      const up = await agent
        .post(`/api/v1/knowledge-bases/${id}/documents`)
        .attach('files', docx, { filename: 'handbook.docx', contentType: DOCX_TYPE })
        .expect(201);
      const docId = up.body.data[0].id as string;
      await processKbIngest({ teamId, documentId: docId });
      const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: docId } });
      const chunks = await prisma.knowledgeChunk.findMany({ where: { documentId: docId }, orderBy: { position: 'asc' } });
      return { text: stored.text, chunks: chunks.map((c) => c.content) };
    };

    const meaning = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Meaning', embeddingModelId: embedModelId, chunkStrategy: 'semantic', chunkSize: 100, chunkOverlap: 0 })
      .expect(201);
    const semantic = await upload(meaning.body.id as string);
    expect(semantic.chunks.length).toBeGreaterThan(0);
    // Holds with or without the `#`: no chunk may be only heading lines, every chunk has body text.
    for (const c of semantic.chunks) {
      const lines = c.split('\n').map((l) => l.replace(/^#{1,6}\s+/, '').trim()).filter(Boolean);
      expect(lines.some((l) => !HANDBOOK_HEADINGS.includes(l))).toBe(true);
    }

    expect(semantic.text).toContain('# Employee Handbook\n\n# Leave');
    const md = await agent
      .post('/api/v1/knowledge-bases')
      .send({ name: 'Headings', embeddingModelId: embedModelId, chunkStrategy: 'markdown', chunkSize: 200, chunkOverlap: 0 })
      .expect(201);
    const byHeading = await upload(md.body.id as string);
    // One chunk per section, each starting with its heading path (Title and Heading 1 are both `#`, siblings).
    expect(byHeading.chunks).toHaveLength(3);
    expect(byHeading.chunks.map((c) => c.split('\n')[0])).toEqual(['Leave', 'Leave > Carry-over', 'Expenses']);
    expect(byHeading.chunks[0]).toContain('Staff get 25 days');
    expect(byHeading.chunks[1]).toContain('Unused days carry over');
    expect(byHeading.chunks[2]).toContain('Claim expenses within 30 days');
  });

  it('refuses empty text, unsupported files and oversize files, storing nothing', async () => {
    const { agent, kbId } = await arrange();
    const empty = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from('   \n\n  '), { filename: 'blank.txt', contentType: 'text/plain' })
      .expect(400);
    expect(empty.body.error.code).toBe('NO_TEXT_EXTRACTED');

    await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.from('PK...'), { filename: 'notes.docx', contentType: 'application/octet-stream' })
      .expect(400);

    await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .attach('files', Buffer.alloc(10 * 1024 * 1024 + 1, 97), { filename: 'big.txt', contentType: 'text/plain' })
      .expect(413);

    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(0);
  });

  it('locks the embedding model once documents exist; delete removes a document and its chunks', async () => {
    const { agent, teamId, kbId, embedModelId } = await arrange();
    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .send({ filename: 'a.md', text: REFUNDS })
      .expect(201);
    const docId = up.body.data[0].id;
    await processKbIngest({ teamId, documentId: docId });

    const other = await registerFakeModels(agent, fake);
    const locked = await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ embeddingModelId: other.embedModelId }).expect(400);
    expect(locked.body.error.code).toBe('KB_MODEL_LOCKED');
    await agent.patch(`/api/v1/knowledge-bases/${kbId}`).send({ embeddingModelId: embedModelId }).expect(200);

    await agent.delete(`/api/v1/knowledge-bases/${kbId}/documents/${docId}`).expect(204);
    const left = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM knowledge_chunks WHERE knowledge_base_id = ${kbId}::uuid`;
    expect(left[0]!.n).toBe(0);
    await agent.delete(`/api/v1/knowledge-bases/${kbId}/documents/${docId}`).expect(404);
  });

  it('marks a document failed with the reason, and reprocess re-queues only a failed one', async () => {
    const { agent, teamId, kbId } = await arrange();
    const up = await agent
      .post(`/api/v1/knowledge-bases/${kbId}/documents`)
      .send({ filename: 'a.md', text: REFUNDS })
      .expect(201);
    const docId = up.body.data[0].id;

    fake.onEmbed(() => null);
    await expect(processKbIngest({ teamId, documentId: docId })).rejects.toThrow();
    // The worker calls this once the last attempt fails.
    await markDocumentFailed(teamId, docId, 'Provider error (500): embedding backend down');
    const failed = (await agent.get(`/api/v1/knowledge-bases/${kbId}/documents`).expect(200)).body.data[0];
    expect(failed).toMatchObject({ status: 'failed', error: 'Provider error (500): embedding backend down' });

    fake.onEmbed(null);
    fake.reset();
    const again = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${docId}/reprocess`).expect(200);
    expect(again.body).toMatchObject({ status: 'pending', error: null });
    await processKbIngest({ teamId, documentId: docId });
    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${docId}/reprocess`).expect(409);
    expect(res.body.error.code).toBe('DOCUMENT_NOT_FAILED');
  });

  it('answers a reprocess of a page that needs its text with how to send it, not a wait', async () => {
    const { agent, kbId } = await arrange();
    const sourceUrl = 'https://example.com/app';
    const up = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ sourceUrl, text: 'Loading' }).expect(201);
    const docId = up.body.data[0].id as string;
    // What the crawler stores for a page with too little text.
    await prisma.knowledgeDocument.update({ where: { id: docId }, data: { status: 'needs_content', source: 'sitemap' } });

    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents/${docId}/reprocess`).expect(409);
    expect(res.body.error.message).not.toMatch(/minute/);
    expect(res.body.error.message).toContain('sourceUrl');
    expect(res.body.error.code).toBe('DOCUMENT_NOT_FAILED');

    // Sending the text, as the message says, is what fixes it.
    const pushed = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ sourceUrl, text: 'The app lets you book a table.' }).expect(200);
    expect(pushed.body.data[0]).toMatchObject({ id: docId, status: 'pending' });
  });
});
