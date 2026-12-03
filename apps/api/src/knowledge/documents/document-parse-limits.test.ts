import JSZip from 'jszip';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';
import { shutdownSqlPool } from '../tables/sql-pool';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

/** A `.docx` of about 10 KB whose document part unpacks to `paragraphs` empty paragraphs. */
async function docxBomb(paragraphs: number): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${'<w:p/>'.repeat(paragraphs)}<w:p><w:r><w:t>end</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

/** A small `.docx` whose text is `paragraphs` paragraphs of `paragraph`. */
async function docxOfText(paragraph: string, paragraphs: number): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const p = `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p.repeat(paragraphs)}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

/** A one-page PDF (under 1 KB) whose page tree claims `claimed` pages through an empty subtree. */
function pdfClaimingPages(claimed: number): Buffer {
  const stream = 'BT /F1 12 Tf 72 720 Td (hello) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count ${claimed} >>`,
    `<< /Type /Pages /Parent 2 0 R /Kids [] /Count ${claimed - 1} >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >>',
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

/** Runs `work` while sampling this process's memory every 25 ms; returns the peak growth in MB. */
async function peakGrowthMb(work: () => Promise<unknown>): Promise<number> {
  const before = process.memoryUsage().rss;
  let peak = before;
  const poll = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 25);
  try {
    await work();
  } finally {
    clearInterval(poll);
  }
  return Math.round((Math.max(peak, process.memoryUsage().rss) - before) / 1e6);
}

// PDF and Word files used to be parsed inside the API process. A 10 KB .docx that unpacks to a
// million paragraphs took 6.6 s and 1.5 GB there, and about 30 KB of it exhausted a 2 GB heap;
// a 681-byte PDF that claims a million pages did the same. Every tenant's requests died with it.
describe('parsing uploaded PDF and Word files is bounded and outside the API process', () => {
  async function arrange() {
    const authed = await authedAgent(app);
    const models = await registerFakeModels(authed.agent, fake);
    const kb = await authed.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201);
    return { ...authed, kbId: kb.body.id as string };
  }

  it('refuses a small .docx that unpacks to an enormous document, without growing the API', async () => {
    const { agent, kbId } = await arrange();
    const file = await docxBomb(1_000_000);
    expect(file.length).toBeLessThan(20_000);
    let res: { status: number; body: { error?: { code: string; message: string } } } | undefined;
    const growth = await peakGrowthMb(async () => {
      res = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).attach('files', file, { filename: 'bomb.docx' });
    });
    expect(res!.status).toBe(400);
    expect(res!.body.error!.message).toMatch(/bomb\.docx/);
    expect(growth).toBeLessThan(300);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(0);
  }, 120_000);

  // The file is capped at 10 MB but its text was not: a small .docx could store any amount of
  // text, held whole by the API until the batch was stored and returned whole by GET.
  it('refuses a small .docx whose text is over 10 MB, naming the file and the limit', async () => {
    const { agent, kbId } = await arrange();
    const file = await docxOfText(`${'The refund policy covers every order. '.repeat(100)}`, 3_000);
    expect(file.length).toBeLessThan(1_000_000);
    const res = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).attach('files', file, { filename: 'long.docx' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/long\.docx.*10 MB/);
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(0);

    const fits = await docxOfText('The refund policy covers every order.', 100);
    await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).attach('files', fits, { filename: 'short.docx' }).expect(201);
  }, 120_000);

  it('refuses a tiny PDF that claims a huge page count, without growing the API', async () => {
    const { agent, kbId } = await arrange();
    let res: { status: number; body: { error?: { code: string; message: string } } } | undefined;
    const growth = await peakGrowthMb(async () => {
      res = await agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).attach('files', pdfClaimingPages(1_000_000), { filename: 'pages.pdf' });
    });
    expect(res!.status).toBe(400);
    expect(res!.body.error!.message).toMatch(/pages\.pdf/);
    expect(growth).toBeLessThan(300);
  }, 120_000);
});
